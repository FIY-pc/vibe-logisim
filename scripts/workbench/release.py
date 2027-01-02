"""Create an unpublished release or publish exactly the reviewed GitHub assets."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import urlopen
from zipfile import ZipFile

REPO = "FIY-pc/vibe-logisim"
WORKFLOW = ".github/workflows/native-workbench.yml"
MANIFEST = "SHA256SUMS"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def api(path, *args):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}", *args]))


def download(path, stream):
    headers = ["-H", "Accept: application/octet-stream"] if path.startswith("releases/") else []
    subprocess.run(["gh", "api", f"repos/{REPO}/{path}", *headers], stdout=stream, check=True)


def tag_object(tag, commit):
    ref = api(f"git/ref/tags/{tag}")
    require(ref["ref"] == f"refs/tags/{tag}", "Unexpected Git reference")
    obj = ref["object"]
    sha = obj["sha"]
    if obj["type"] == "tag":
        obj = api(f"git/tags/{sha}")["object"]
    require(obj["type"] == "commit" and obj["sha"] == commit, "The tag no longer points to this commit")
    return sha


def releases(tag):
    # The by-tag endpoint only finds published releases. Writers can list drafts.
    pages = api("releases?per_page=100", "--paginate", "--slurp")
    return [r for page in pages for r in page if r["tag_name"] == tag]


def release_identity(tag, commit, tag_sha, release):
    notes = Path(f"docs/releases/{tag}.md").read_text(encoding="utf-8").strip()
    body = release["body"].replace("\r\n", "\n").strip()
    require(release["tag_name"] == tag and release["name"] == tag and not release["prerelease"]
            and body == notes and body,
            "The release title, type or notes changed")
    # Publication changes draft, published_at, links and counters. None defines a build.
    return dict(repository=REPO, tag=tag, commit=commit, tag_object=tag_sha,
                release=release["id"], target=release["target_commitish"], notes=sha256(release["body"].encode()))


def snapshot(tag, commit, *, partial=False):
    matches = releases(tag)
    require(len(matches) == 1, "Expected exactly one release for this tag")
    release = matches[0]
    assets = {}
    for asset in api(f"releases/{release['id']}/assets?per_page=100"):
        name = asset["name"]
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name) and name not in assets
                and asset["state"] == "uploaded" and asset["size"] > 0
                and re.fullmatch(r"sha256:[0-9a-f]{64}", asset["digest"] or ""),
                "Invalid, duplicate or incomplete release asset")
        assets[name] = {k: asset[k] for k in ("id", "size", "digest")}
    if not partial:
        require(len(assets) == 13 and MANIFEST in assets and sum(n.endswith(".whl") for n in assets) == 4,
                "Expected eight desktop packages, four wheels and SHA256SUMS")
    identity = release_identity(tag, commit, tag_object(tag, commit), release)
    return dict(identity, assets=assets), release["draft"]


def check_files(folder, assets, *, partial=False):
    names = {p.name for p in folder.iterdir()}
    require(len(names) == 13 and MANIFEST in names and sum(n.endswith(".whl") for n in names) == 4
            and (assets.keys() <= names if partial else assets.keys() == names), "Unexpected release files")
    lines = []
    for name in sorted(names):
        path = folder / name
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name)
                and path.is_file() and not path.is_symlink(), f"Invalid file: {name}")
        digest = file_hash(path)
        if name in assets:
            require(path.stat().st_size == assets[name]["size"] and "sha256:" + digest == assets[name]["digest"],
                    f"Incorrect file: {name}")
        if name != MANIFEST:
            lines.append(f"{digest}  {name}\n")
    require((folder / MANIFEST).read_bytes() == "".join(lines).encode(), "Invalid SHA256SUMS")
    return names - assets.keys()


def draft_record():
    return Path(os.environ["RUNNER_TEMP"]) / "release-draft" / "draft.json"


def prepare(tag, commit):
    # Persist the server-assigned ID before any asset upload. A tag or title
    # alone cannot show that an existing draft belongs to this workflow run.
    record = draft_record()
    if record.exists():
        require(int(os.environ["GITHUB_RUN_ATTEMPT"]) > 1, "Unexpected draft record on the first attempt")
        return
    tag_sha = tag_object(tag, commit)
    require(not releases(tag), "Release already exists without a draft record for this run. Do not replace it.")
    row = api("releases", "-X", "POST", "-f", f"tag_name={tag}", "-f", f"target_commitish={commit}",
              "-f", f"name={tag}", "-F", f"body=@docs/releases/{tag}.md", "-F", "draft=true")
    require(row["draft"] and not row["assets"], "Expected an empty draft")
    identity = release_identity(tag, commit, tag_sha, row)
    record.parent.mkdir(exist_ok=True)
    with record.open("x", encoding="utf-8") as out:
        json.dump(dict(run=int(os.environ["GITHUB_RUN_ID"]), identity=identity,
                       manifest=file_hash(Path("dist") / MANIFEST)), out)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        print("created=true", file=out)


def draft(tag, commit):
    dist = Path("dist")
    record = json.loads(draft_record().read_text(encoding="utf-8"))
    current, unpublished = snapshot(tag, commit, partial=True)
    assets = current.pop("assets")
    require(unpublished and record == dict(run=int(os.environ["GITHUB_RUN_ID"]), identity=current,
                                           manifest=file_hash(dist / MANIFEST)),
            "Draft or build does not match the original workflow run")
    # Verify *all* existing assets and the original build before the first write.
    for name in sorted(check_files(dist, assets, partial=True)):
        url = f"https://uploads.github.com/repos/{REPO}/releases/{current['release']}/assets?name={name}"
        subprocess.run(["gh", "api", url, "-X", "POST", "-H", "Content-Type: application/octet-stream",
                        "--input", dist / name, "--silent"], check=True)
    identity, unpublished = snapshot(tag, commit)
    require(unpublished and identity == dict(current, assets=identity["assets"])
            and all(identity["assets"].get(n) == a for n, a in assets.items()), "Draft changed during upload")
    check_files(dist, identity["assets"])
    review = dict(run=int(os.environ["GITHUB_RUN_ID"]), attempt=int(os.environ["GITHUB_RUN_ATTEMPT"]),
                  identity=identity)
    Path("review.json").write_text(json.dumps(review, sort_keys=True, indent=2) + "\n", encoding="utf-8")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
        print(f"### Draft {tag} · release ID `{identity['release']}`\n", file=out)
        print(f"Commit `{commit}` · SHA256SUMS `{file_hash(dist / MANIFEST)}`\n", file=out)


def approved_identity(token, tag, commit):
    require(re.fullmatch(r"[1-9]\d{0,19}:[a-f0-9]{64}", token), "Expected the review value from the tag run")
    artifact_id, digest = token.split(":")
    endpoint = f"actions/artifacts/{artifact_id}"
    artifact = api(endpoint)
    require(artifact["name"].startswith(f"release-review-{tag}-") and not artifact["expired"]
            and artifact["size_in_bytes"] < 65536, "Missing or invalid review artifact")
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "review.zip"
        with path.open("wb") as stream:
            download(endpoint + "/zip", stream)
        require("sha256:" + file_hash(path) == artifact["digest"], "Review archive digest mismatch")
        with ZipFile(path) as archive:
            require(archive.namelist() == ["review.json"] and archive.getinfo("review.json").file_size < 65536,
                    "Invalid review archive")
            data = archive.read("review.json")
    require(sha256(data) == digest, "Review digest mismatch")
    review = json.loads(data)
    run_id = artifact["workflow_run"]["id"]
    require(review["run"] == run_id and type(review["attempt"]) is int
            and artifact["name"] == f"release-review-{tag}-{review['attempt']}", "Review build mismatch")
    run = api(f"actions/runs/{run_id}/attempts/{review['attempt']}")
    require(run["event"] == "push" and run["path"].split("@")[0] == WORKFLOW
            and run["head_branch"] == tag and run["head_sha"] == commit and run["conclusion"] == "success"
            and run["repository"]["full_name"] == REPO, "Expected a successful Workbench push for this tag")
    return review["identity"]


def pypi_release(version):
    try:
        with urlopen(f"https://pypi.org/pypi/vibelogisim/{version}/json", timeout=30) as response:
            return json.load(response)
    except HTTPError as exc:
        with exc:
            if exc.code != 404:
                raise
            return None


def missing_wheels(version, assets):
    wheels = {n for n in assets if n.endswith(".whl")}
    remote = pypi_release(version)
    if remote is None:
        return wheels
    info = remote["info"]
    require(info["name"] == "vibelogisim" and info["version"] == version and not info["yanked"],
            "Unexpected or yanked PyPI version")
    for row in remote["urls"]:
        name = row["filename"]
        require(name in wheels and row["packagetype"] == "bdist_wheel" and not row["yanked"]
                and row["size"] == assets[name]["size"]
                and "sha256:" + row["digests"]["sha256"] == assets[name]["digest"],
                "Unexpected, duplicate, yanked or mismatched file on PyPI")
        wheels.remove(name)
    return wheels


def inspect_release(tag, commit, token, folder):
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag), "Invalid version tag")
    identity = approved_identity(token, tag, commit)
    current, unpublished = snapshot(tag, commit)
    require(current == identity, "Release or assets differ from the reviewed build")
    folder.mkdir(parents=True)
    for name, asset in identity["assets"].items():
        with (folder / name).open("xb") as stream:
            download(f"releases/assets/{asset['id']}", stream)
    check_files(folder, identity["assets"])
    print(f"Verified 13 files from release {identity['release']} at {commit}.")
    return identity, unpublished


def publish(tag, commit, token):
    with TemporaryDirectory() as tmp:
        folder = Path(tmp) / "verified"
        identity, unpublished = inspect_release(tag, commit, token, folder)
        assets = identity["assets"]
        missing = missing_wheels(tag[1:], assets)
        if unpublished:
            require(len(missing) == 4, "A draft cannot supersede an existing PyPI version")
            require(snapshot(tag, commit) == (identity, True), "Draft changed during verification")
            api(f"releases/{identity['release']}", "-X", "PATCH", "-F", "draft=false")
        require(snapshot(tag, commit) == (identity, False), "Published release differs from the reviewed draft")
        if missing:
            pending = Path("pending")
            pending.mkdir()
            for name in sorted(missing):
                (pending / name).write_bytes((folder / name).read_bytes())
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
            print(f"missing={len(missing)}", file=out)
        print(f"Verified release {identity['release']} at {commit}. Missing PyPI wheels: {len(missing)}.")


def main(command):
    if command == "inspect":
        tag, token, destination = sys.argv[2:]
        commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        identity, unpublished = inspect_release(tag, commit, token, Path(destination))
        require(snapshot(tag, commit) == (identity, unpublished), "Release changed during inspection")
        if not unpublished:
            require(not missing_wheels(tag[1:], identity["assets"]), "PyPI is missing reviewed wheels")
            print("All four PyPI wheels match the published files.")
        return
    tag = os.environ["GITHUB_REF_NAME"]
    commit = os.environ["GITHUB_SHA"]
    require(os.environ["GITHUB_REPOSITORY"] == REPO and re.fullmatch(r"v\d+\.\d+\.\d+", tag)
            and os.environ["GITHUB_REF"] == f"refs/tags/{tag}" and re.fullmatch(r"[0-9a-f]{40}", commit),
            "Expected an official release tag")
    event = os.environ["GITHUB_EVENT_NAME"]
    if command == "preflight" and event == "push":
        require(os.environ["NEW_TAG"] == "true", "Tag updates cannot create a release")
        tag_object(tag, commit)
        for artifact in api(f"actions/artifacts?name=release-draft-{tag}")["artifacts"]:
            run = api(f"actions/runs/{artifact['workflow_run']['id']}")
            require(run["event"] != "push" or run["path"].split("@")[0] != WORKFLOW
                    or run["head_branch"] != tag, "Retry only the original draft job instead of rebuilding")
    elif command == "prepare" and event == "push":
        prepare(tag, commit)
    elif command == "draft" and event == "push":
        draft(tag, commit)
    elif command == "publish" and event == "workflow_dispatch" and os.environ.get("APPROVE") == "true":
        publish(tag, commit, os.environ["REVIEW"])
    else:
        raise ValueError("Invalid release operation or missing approval")


if __name__ == "__main__":
    main(sys.argv[1])
