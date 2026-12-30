use super::*;
use crate::{DocumentRequest, FolderRequest, Request};
use std::fs;
use vibe_circuit_document::{
    EMPTY_CIRCUIT, Edit, Point,
    display::{KEY, LEGACY_KEY},
};

fn picture(format: ImageFormat) -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(2, 3)
        .write_to(&mut bytes, format)
        .unwrap();
    bytes.into_inner()
}

fn screen(path: &str) -> Edit {
    let definition = json!({
        "version":1, "size":[320,180], "inputs":[{"name":"D","width":4}], "update":"live",
        "assets":{"ball":path,"other":"private.png"},
        "layers":[{"kind":"group","id":"g","x":0,"y":0,"children":[
            {"kind":"image","id":"p","x":10,"y":20,"width":2,"height":3,
             "source":{"index":"D","frames":{"0":null,"1":"ball","2":"ball"}}}
        ]}]
    });
    Edit::Place {
        name: "VibeDisplay_4".into(),
        library: None,
        location: Point { x: 120, y: 200 },
        attributes: BTreeMap::from([(KEY.into(), definition.to_string())]),
    }
}

async fn request(host: &Host, doc: &Value, mut body: Value) -> Result<Value> {
    body["id"] = doc["id"].clone();
    body["revision"] = doc["revision"].clone();
    host.dispatch(Request::from_value(body)?).await
}

async fn import(host: &Host, doc: &Value) -> String {
    let bytes = picture(ImageFormat::Png);
    let result = request(
        host,
        doc,
        json!({"op":"importDisplayImage","data":BASE64.encode(&bytes)}),
    )
    .await
    .unwrap();
    let path = result["path"].as_str().unwrap().to_owned();
    assert_eq!(path, format!("display-assets/{}.png", digest(&bytes)));
    path
}
async fn place(host: &Host, doc: &Value, path: &str) -> Value {
    request(
        host,
        doc,
        json!({"op":"edit","circuit":doc["main"],"edit":screen(path)}),
    )
    .await
    .unwrap()["change"]
        .clone()
}

#[test]
fn only_static_raster_files_inside_the_circuit_directory() {
    for f in [ImageFormat::Png, ImageFormat::WebP, ImageFormat::Jpeg] {
        assert_eq!(Image::parse(picture(f)).unwrap().format, f);
    }
    assert!(Image::parse(b"\x89PNG\r\n\x1a\n".to_vec()).is_err());
    assert!(Image::parse(b"<svg/>".to_vec()).is_err());
    for path in [
        "../x.png",
        "/x.jpg",
        "C:/file.png",
        "a\\b.png",
        "a/./b.png",
        "a//b.png",
        "COM1.png",
        "b.svg",
        "file.png:meta",
        "a./b.png",
    ] {
        assert!(check_path(path).is_err(), "{path}");
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let path = root.join("test.circ");
    fs::write(root.join("示例.png"), picture(ImageFormat::Png)).unwrap();
    fs::write(root.join("bad.jpg"), picture(ImageFormat::Png)).unwrap();
    let pending = Pending::default();
    assert!(pending.read(Some(&path), "示例.png").is_ok());
    assert!(pending.read(Some(&path), "bad.jpg").is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(root.join("示例.png"), root.join("link.png")).unwrap();
        assert!(pending.read(Some(&path), "link.png").is_err());
    }
}

#[tokio::test]
async fn only_applied_imports_recover_on_restart_and_discard_clears_them() {
    let temp = tempfile::tempdir().unwrap();
    let state = temp.path().join("state");
    let recoveries = || {
        fs::read_dir(state.join("session"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.path().extension().is_some_and(|e| e == "display"))
            .count()
    };
    let create = || Host::new(temp.path().into(), state.clone(), None).unwrap();
    let host = create();
    let doc = host
        .dispatch(DocumentRequest::New {
            name: "board.circ".into(),
        })
        .await
        .unwrap();
    let path = import(&host, &doc).await;
    assert_eq!(import(&host, &doc).await, path);
    assert_eq!(recoveries(), 0);
    let fetch = json!({"op":"readDisplayImage","path":path});
    assert!(request(&host, &doc, fetch.clone()).await.is_err());
    let edited = place(&host, &doc, &path).await;
    assert_eq!(recoveries(), 1);
    assert!(request(&host, &doc, fetch.clone()).await.is_err());
    assert!(
        request(
            &host,
            &edited,
            json!({"op":"readDisplayImage","path":"private.png"})
        )
        .await
        .is_err()
    );
    let bytes = request(&host, &edited, fetch.clone()).await.unwrap();
    assert_eq!(
        bytes["data"],
        format!(
            "data:image/png;base64,{}",
            BASE64.encode(picture(ImageFormat::Png))
        )
    );
    let other = host
        .dispatch(DocumentRequest::New {
            name: "copy.circ".into(),
        })
        .await
        .unwrap();
    let other = place(&host, &other, &path).await;
    assert!(request(&host, &other, fetch.clone()).await.is_err());
    let undone = request(&host, &edited, json!({"op":"undo"})).await.unwrap()["change"].clone();
    host.shutdown().await;
    drop(host);
    let host = create();
    assert!(request(&host, &undone, fetch.clone()).await.is_err());
    let edited = request(&host, &undone, json!({"op":"redo"})).await.unwrap()["change"].clone();
    assert_eq!(request(&host, &edited, fetch).await.unwrap(), bytes);
    request(&host, &edited, json!({"op":"close","discard":true}))
        .await
        .unwrap();
    assert_eq!(recoveries(), 0);
    assert!(!temp.path().join(&path).exists());
}

#[tokio::test]
async fn save_as_and_export_copy_only_used_pictures_and_never_clobber() {
    let temp = tempfile::tempdir().unwrap();
    let state = temp.path().join("state");
    let host = Host::new(temp.path().into(), state, None).unwrap();
    let source = temp.path().join("project.circ");
    fs::write(&source, EMPTY_CIRCUIT).unwrap();
    let doc = host
        .dispatch(DocumentRequest::Open {
            path: source.clone(),
        })
        .await
        .unwrap();
    let name = import(&host, &doc).await;
    let asset = temp.path().join(&name);
    let doc = place(&host, &doc, &name).await;
    assert!(!asset.exists());
    let zip = request(&host, &doc, json!({"op":"projectExport"}))
        .await
        .unwrap();
    let zipped = BASE64.decode(zip["data"].as_str().unwrap()).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(zipped)).unwrap();
    let mut content = Vec::new();
    archive
        .by_name(&format!("project/{name}"))
        .unwrap()
        .read_to_end(&mut content)
        .unwrap();
    assert_eq!(content, picture(ImageFormat::Png));
    assert!(archive.by_name("project/private.png").is_err());
    assert!(!asset.exists());
    let fresh = temp.path().join("new");
    fs::create_dir(&fresh).unwrap();
    let copy = fresh.join("copy.circ");
    let save_as = json!({"op":"save","path":copy});
    fs::write(&copy, b"target").unwrap();
    assert!(request(&host, &doc, save_as.clone()).await.is_err());
    assert!(!fresh.join(&name).exists());
    assert!(!fresh.join("display-assets").exists());
    fs::remove_file(&copy).unwrap();
    fs::create_dir_all(asset.parent().unwrap()).unwrap();
    fs::write(&asset, b"existing").unwrap();
    assert!(request(&host, &doc, json!({"op":"save"})).await.is_err());
    assert_eq!(fs::read(&asset).unwrap(), b"existing");
    assert_eq!(fs::read_to_string(&source).unwrap(), EMPTY_CIRCUIT);
    fs::remove_file(&asset).unwrap();
    let saved = request(&host, &doc, json!({"op":"save"})).await.unwrap();
    assert_eq!(fs::read(&asset).unwrap(), content);
    let copied = request(&host, &saved, save_as).await.unwrap();
    assert_eq!(fs::read(fresh.join(&name)).unwrap(), content);
    let mut other = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(3, 2)
        .write_to(&mut other, ImageFormat::Png)
        .unwrap();
    fs::write(fresh.join(&name), other.into_inner()).unwrap();
    for query in [
        json!({"op":"readDisplayImage","path":name}),
        json!({"op":"projectExport"}),
    ] {
        let error = request(&host, &copied, query).await.unwrap_err();
        assert!(error.to_string().contains("图片内容已改变"), "{error}");
    }
    let info = request(&host, &copied, json!({"op":"projectInfo"}))
        .await
        .unwrap();
    assert_eq!(info["exportable"], false);
    fs::remove_file(fresh.join(&name)).unwrap();
    assert!(
        request(&host, &copied, json!({"op":"readDisplayImage","path":name}))
            .await
            .is_err()
    );
    assert_eq!(
        request(&host, &copied, json!({"op":"projectInfo"}))
            .await
            .unwrap()["exportable"],
        false
    );
    assert!(
        request(&host, &copied, json!({"op":"projectExport"}))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn folder_autosave_writes_the_import_only_after_the_edit() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("work");
    fs::create_dir(&project).unwrap();
    let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
    let source = project.join("project.circ");
    fs::write(&source, EMPTY_CIRCUIT).unwrap();
    host.dispatch(FolderRequest::FolderOpen {
        path: project.clone(),
    })
    .await
    .unwrap();
    let doc = host
        .dispatch(DocumentRequest::Open {
            path: source.clone(),
        })
        .await
        .unwrap();
    let path = import(&host, &doc).await;
    assert!(!project.join(&path).exists());
    let doc = place(&host, &doc, &path).await;
    assert_eq!(doc["dirty"], false);
    assert_eq!(
        fs::read(project.join(&path)).unwrap(),
        picture(ImageFormat::Png)
    );
    assert!(fs::read_to_string(&source).unwrap().contains(&path));
}

#[tokio::test]
async fn reviewed_export_never_replaces_a_required_version_with_an_editable_only_package() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let host = Host::new(root.into(), root.join("state"), None).unwrap();
    let source = root.join("board.circ");
    let library = root.join("controls.circ");
    fs::write(
        &source,
        r##"<project source="2.7.1" version="1.0">
        <lib name="1" desc="file#controls.circ"/><main name="board"/>
        <circuit name="board"><comp lib="1" name="controls" loc="(200,100)"/></circuit>
    </project>"##,
    )
    .unwrap();
    fs::write(&library, r##"<project source="2.7.1" version="1.0">
        <lib name="1" desc="#I/O"/><main name="controls"/>
        <circuit name="controls"><comp lib="1" name="Button" loc="(100,100)">
        <a name="buttonDefinition" val='{"version":1,"width":100,"height":60,"radius":0.2,"color":"#2366ae","label":"Go"}'/>
        </comp></circuit></project>"##).unwrap();
    let doc = host
        .dispatch(DocumentRequest::Open { path: source })
        .await
        .unwrap();
    let plan = request(&host, &doc, json!({"op":"projectExportPreview"}))
        .await
        .unwrap();
    assert!(plan.get("data").is_none() && plan.get("verification").is_none());
    assert_eq!(plan["logisim"]["status"], "unavailable");
    let reason = plan["logisim"]["reason"].as_str().unwrap();
    assert!(reason.contains("电路库中含按钮"));
    let target = root.join("previous.zip");
    fs::write(&target, b"previous").unwrap();
    let mut save = json!({"op":"projectExport","path":target,"expected_revision":digest(b"previous"),
        "include_logisim":true,"expected_libraries":plan["libraryRevision"],"expected_package":plan["packageRevision"]});
    let error = request(&host, &doc, save.clone()).await.unwrap_err();
    assert!(error.to_string().contains(reason));
    assert_eq!(fs::read(&target).unwrap(), b"previous");
    save["include_logisim"] = json!(false);
    let saved = request(&host, &doc, save).await.unwrap();
    assert!(saved["logisim"].is_null());
    let mut archive = zip::ZipArchive::new(fs::File::open(target).unwrap()).unwrap();
    assert!(archive.by_name("project/board.circ").is_ok());
    assert!(
        !archive
            .file_names()
            .any(|entry| entry.unwrap().starts_with("logisim/"))
    );
    let mut guide = String::new();
    archive
        .by_name("README.txt")
        .unwrap()
        .read_to_string(&mut guide)
        .unwrap();
    assert!(guide.contains("本次未附带原版可运行版本"));
}

#[tokio::test]
async fn library_images_resolve_beside_their_own_circuits_and_collisions_stop_export() {
    let temp = tempfile::tempdir().unwrap();
    let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
    let root = temp.path();
    let library = root.join("left/device.circ");
    let path = "assets/icon.png";
    let png = picture(ImageFormat::Png);
    for folder in ["left", "right"] {
        fs::create_dir_all(root.join(folder).join("assets")).unwrap();
    }
    fs::write(&library, EMPTY_CIRCUIT).unwrap();
    fs::write(root.join("left").join(path), &png).unwrap();
    let open = |path| host.dispatch(DocumentRequest::Open { path });
    let doc = open(library.clone()).await.unwrap();
    let doc = place(&host, &doc, path).await;
    request(&host, &doc, json!({"op":"save"})).await.unwrap();
    let legacy = fs::read_to_string(&library)
        .unwrap()
        .replace(KEY, LEGACY_KEY);
    fs::write(root.join("right/device.circ"), legacy).unwrap();

    let main = root.join("project.circ");
    fs::write(
        &main,
        r##"<project source="2.7.1" version="1.0">
        <lib desc="#Wiring" name="0"/>
        <lib desc="file#left/device.circ" name="1"/>
        <lib desc="file#right/device.circ" name="2"/>
        <main name="main"/><circuit name="main">
          <comp lib="1" name="main" loc="(100,100)"/>
          <comp lib="2" name="main" loc="(200,100)"/>
        </circuit></project>"##,
    )
    .unwrap();
    let main = open(main).await.unwrap();
    let export = || request(&host, &main, json!({"op":"projectExport"}));
    assert!(export().await.is_err());
    assert!(
        request(&host, &main, json!({"op":"readDisplayImage","path":path}))
            .await
            .is_err()
    );
    let other = root.join("right").join(path);
    fs::write(&other, &png).unwrap();
    let plan = request(&host, &main, json!({"op":"projectExportPreview"}))
        .await
        .unwrap();
    let zip = export().await.unwrap();
    assert_eq!(zip["logisim"]["status"], "unavailable");
    assert!(
        zip["openingHint"]
            .as_str()
            .unwrap()
            .contains("电路库中含自定义面板")
    );
    let zipped = BASE64.decode(zip["data"].as_str().unwrap()).unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(zipped)).unwrap();
    let mut guide = String::new();
    archive
        .by_name("README.txt")
        .unwrap()
        .read_to_string(&mut guide)
        .unwrap();
    assert_eq!(guide.matches("- 自定义面板").count(), 1);
    assert!(guide.contains("未生成原版可运行版本"));
    assert!(!guide.contains("logisim/"));
    let mut bytes = Vec::new();
    archive
        .by_name("project/libraries/assets/icon.png")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, png);
    assert!(archive.by_name("project/assets/icon.png").is_err());
    let mut different = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(4, 4)
        .write_to(&mut different, ImageFormat::Png)
        .unwrap();
    fs::write(&other, different.into_inner()).unwrap();
    assert!(export().await.is_err());
    // Both images now agree with each other but no longer match the reviewed package.
    fs::copy(&other, root.join("left").join(path)).unwrap();
    let stale = request(
        &host,
        &main,
        json!({
            "op":"projectExport","expected_package":plan["packageRevision"],"include_logisim":false,
        }),
    )
    .await
    .unwrap_err();
    assert!(stale.to_string().contains("导出内容已改变"), "{stale}");
    assert!(export().await.is_ok());
}

fn button() -> Value {
    json!({"version":1,"width":100,"height":60,"radius":0.32,"label":"","color":"#e7edf6"})
}

fn button_text(key: &Value) -> String {
    format!("\n{}\n", serde_json::to_string_pretty(key).unwrap())
}

#[test]
fn only_an_unambiguous_io_button_can_reference_an_icon() {
    let mut key = button();
    key["icon"] = json!("private.png");
    let attr = format!(r#"<a name="buttonDefinition">{key}</a>"#);
    let read = |lib: &str, attrs: &str| {
        let part = format!(r#"<comp {lib} name="Button" loc="(200,100)">{attrs}</comp>"#);
        let xml = EMPTY_CIRCUIT.replace("</circuit>", &format!("{part}</circuit>"));
        let doc = Document::from_bytes("board.circ".into(), None, xml.into_bytes(), true).unwrap();
        references(&doc)
    };
    for lib in ["", r#"lib="0""#, r#"lib="missing""#] {
        assert!(read(lib, &attr).unwrap().is_empty());
    }
    assert!(read(r#"lib="5""#, &attr.repeat(2)).is_err());
}

#[tokio::test]
async fn button_icons_follow_the_keycap_through_undo_save_and_project_export() {
    let temp = tempfile::tempdir().unwrap();
    let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
    let source = temp.path().join("keys.circ");
    let native = r#"<comp lib="5" name="Button" loc="(200,200)"/>"#;
    let xml = EMPTY_CIRCUIT.replace(
        "</circuit>",
        &format!(
            r#"{native}<comp lib="5" name="Button" loc="(200,100)">
            <a name="buttonDefinition" val="{}"/></comp></circuit>"#,
            button().to_string().replace('"', "&quot;")
        ),
    );
    fs::write(&source, xml).unwrap();
    let doc = host
        .dispatch(DocumentRequest::Open {
            path: source.clone(),
        })
        .await
        .unwrap();
    let path = import(&host, &doc).await;
    let fetch = json!({"op":"readDisplayImage","path":path});
    let edit = |id: &str, data: &Value| {
        json!({"op":"edit","circuit":"main","edit":{
            "kind":"attributes","id":id,"values":{"buttonDefinition":button_text(data)}
        }})
    };
    let mut key = button();
    key["icon"] = json!("../private.png");
    assert!(request(&host, &doc, edit("c200_100", &key)).await.is_err());
    key["icon"] = json!(path);
    key["label"] = json!("A & B");
    key["key"] = json!("Space");
    assert!(request(&host, &doc, edit("c200_200", &key)).await.is_err());
    let changed = request(&host, &doc, edit("c200_100", &key)).await.unwrap()["change"].clone();
    assert!(request(&host, &doc, fetch.clone()).await.is_err());
    let image = request(&host, &changed, fetch.clone()).await.unwrap();
    let undone = request(&host, &changed, json!({"op":"undo"}))
        .await
        .unwrap()["change"]
        .clone();
    assert!(request(&host, &undone, fetch.clone()).await.is_err());
    let edited = request(&host, &undone, json!({"op":"redo"})).await.unwrap()["change"].clone();
    let zip = request(&host, &edited, json!({"op":"projectExport"}))
        .await
        .unwrap();
    let archive = BASE64.decode(zip["data"].as_str().unwrap()).unwrap();
    let copy = temp.path().join("copy");
    zip::ZipArchive::new(Cursor::new(archive))
        .unwrap()
        .extract(&copy)
        .unwrap();
    assert!(!temp.path().join(&path).exists());
    request(&host, &edited, json!({"op":"save"})).await.unwrap();
    assert_eq!(
        fs::read(temp.path().join(&path)).unwrap(),
        picture(ImageFormat::Png)
    );
    let saved = fs::read_to_string(&source).unwrap();
    assert!(saved.contains(native));
    assert!(saved.contains("<a name=\"buttonDefinition\">\n{\n"));
    assert!(saved.contains(r#""label": "A &amp; B""#));
    let reopened = host
        .dispatch(DocumentRequest::Open {
            path: copy.join("project/keys.circ"),
        })
        .await
        .unwrap();
    assert_eq!(
        reopened["circuits"][0]["components"][1]["attributes"]["buttonDefinition"],
        button_text(&key)
    );
    assert_eq!(request(&host, &reopened, fetch).await.unwrap(), image);
    host.shutdown().await;
}

#[tokio::test]
#[ignore = "requires the installed compatibility JAR and JDK (npm run setup)"]
async fn button_placement_and_live_edit_preserve_the_native_output() {
    let temp = tempfile::tempdir().unwrap();
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap();
    let host = Host::new(root, temp.path().join("state"), None).unwrap();
    let send = |body| host.dispatch(Request::from_value(body).unwrap());
    let xml = EMPTY_CIRCUIT
        .replace(r##"<lib desc="#I/O" name="5"/>"##, "")
        .replace(
            "</circuit>",
            r#"
            <comp lib="0" name="Pin" loc="(300,100)">
              <a name="output" val="true"/><a name="facing" val="west"/>
            </comp><wire from="(200,100)" to="(300,100)"/>
            <comp lib="4" name="Counter" loc="(300,300)">
              <a name="width" val="2"/><a name="max" val="0x3"/>
            </comp><comp lib="0" name="Clock" loc="(280,320)"/></circuit>"#,
        );
    let doc = send(json!({"op":"import","name":"board.circ","xml":xml}))
        .await
        .unwrap();
    let mut cap = button();
    cap["key"] = json!("Space");
    let attrs = json!({"buttonDefinition":button_text(&cap)});
    let template = |op: &str, library: &str| {
        json!({
            "op":op,"circuit":"main","name":"Button","library":library,"attributes":attrs
        })
    };
    request(&host, &doc, template("builtinTemplate", "I/O"))
        .await
        .unwrap();
    let edit = |kind, lib: &str, y| {
        json!({"op":"edit","circuit":"main","edit":{
            "kind":kind,"name":"Button","library":lib,"location":{"x":200,"y":y},"attributes":attrs
        }})
    };
    let placed = request(&host, &doc, edit("placeBuiltin", "I/O", 100))
        .await
        .unwrap()["change"]
        .clone();
    let part = placed["circuits"][0]["components"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "c200_100")
        .unwrap();
    assert_eq!(
        part["attributes"]["buttonDefinition"],
        attrs["buttonDefinition"]
    );
    let lib = part["library"].as_str().unwrap();
    request(&host, &placed, template("template", lib))
        .await
        .unwrap();
    assert!(
        request(&host, &placed, edit("place", lib, 100))
            .await
            .is_err()
    );
    // Clipboard paste submits the entire saved native property set.
    let mut copy = json!({"kind":"place","name":"Button","library":lib,
        "location":{"x":200,"y":200},"attributes":part["attributes"]});
    copy["attributes"]["buttonDefinition"] = button_text(&button()).into();
    let board = request(
        &host,
        &placed,
        json!({"op":"edit","circuit":"main",
        "edit":{"kind":"batch","edits":[copy]}}),
    )
    .await
    .unwrap()["change"]
        .clone();
    let run = send(json!({"op":"simulationStart","documentId":doc["id"],
        "revision":board["revision"],"circuit":"main","engine":"compatibility"}))
    .await
    .unwrap();
    let command = async |command: Value| {
        let mut frames = host.simulation.subscribe();
        let ack = send(json!({"op":"simulationCommand","runId":run["runId"],"command":command}))
            .await
            .unwrap();
        // The Java worker acknowledges a command before publishing its frame.
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let sequence = ack["commandSequence"].as_u64().unwrap();
            while host.simulation.frame().unwrap().1.command_sequence < sequence {
                frames.next().await.unwrap();
            }
        })
        .await
        .unwrap();
    };
    let level = |id: &str| {
        host.simulation
            .frame()
            .unwrap()
            .1
            .components
            .into_iter()
            .find(|p| p.id == id)
            .unwrap()
            .ports[0]
            .signal
            .value
            .unwrap()
    };
    let modify = |data: &Value| {
        json!({"op":"edit","circuit":"main","edit":{
            "kind":"attributes","id":"c200_100","values":{"buttonDefinition":button_text(data)}
        }})
    };
    command(json!({"kind":"trace","signals":[{"componentId":"c300_300","port":0}]})).await;
    command(json!({"kind":"tick"})).await;
    assert_eq!(level("c300_300"), 1);
    let (_, before, trace) = host.simulation.frame().unwrap();
    assert_eq!(before.clock.ticks, 1);
    cap["color"] = json!("#abcdef");
    let changed = request(&host, &board, modify(&cap)).await.unwrap()["change"].clone();
    let (owner, after, wave) = host.simulation.frame().unwrap();
    assert_eq!(owner.run_id, run["runId"]);
    assert_eq!(owner.revision, changed["revision"]);
    assert_eq!(after, before);
    assert_eq!(wave, trace);
    assert_eq!(level("c300_100"), 0);
    command(json!({"kind":"button","componentId":"c200_100","value":"1"})).await;
    assert_eq!(level("c300_100"), 1);
    assert_eq!(level("c200_200"), 0);
    cap["key"] = json!("ArrowLeft");
    let edited = request(&host, &changed, modify(&cap)).await.unwrap();
    let current = host.simulation.frame().unwrap().0;
    assert_eq!(current.run_id, run["runId"]);
    assert_eq!(current.revision, edited["revision"]);
    assert_eq!(level("c300_100"), 1);
    // A release queued by the original binding still reaches the same run.
    command(json!({"kind":"button","componentId":"c200_100","value":"0"})).await;
    assert_eq!(level("c300_100"), 0);
    assert_eq!(level("c300_300"), 1);
    command(json!({"kind":"tick"})).await;
    command(json!({"kind":"tick"})).await;
    assert_eq!(level("c300_300"), 2);
    host.shutdown().await;
}

#[tokio::test]
async fn importing_an_image_cannot_displace_a_library_on_auto_or_manual_save() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("project");
    fs::create_dir(&dir).unwrap();
    let host = Host::new(temp.path().into(), temp.path().join("state"), None).unwrap();
    let filename = format!("{}.png", digest(&picture(ImageFormat::Png)));
    let path = format!("display-assets/{filename}");
    let source = dir.join("project.circ");
    let initial = EMPTY_CIRCUIT.replacen(
        "<main ",
        &format!(r#"<lib name="99" desc="file#{path}"/><main "#),
        1,
    );
    fs::write(dir.join(&filename), EMPTY_CIRCUIT).unwrap();
    fs::write(&source, &initial).unwrap();
    host.dispatch(FolderRequest::FolderOpen { path: dir.clone() })
        .await
        .unwrap();
    let doc = host
        .dispatch(DocumentRequest::Open {
            path: source.clone(),
        })
        .await
        .unwrap();
    assert_eq!(import(&host, &doc).await, path);
    let edited = place(&host, &doc, &path).await;
    assert_eq!(edited["dirty"], true);
    let error = request(&host, &edited, json!({"op":"save"}))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("电路库"), "{error}");
    assert_eq!(fs::read_to_string(&source).unwrap(), initial);
    assert_eq!(
        fs::read_to_string(dir.join(filename)).unwrap(),
        EMPTY_CIRCUIT
    );
    assert!(!dir.join("display-assets").exists());
    host.shutdown().await;
}
