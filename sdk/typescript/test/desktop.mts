import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Client, Desktop, Project, SDKError } from "../node.ts";
import { testEnv } from "./environment.ts";

// Run a scripted peer over actual child pipes. Do not consult an installed
// application, an invitation, a workspace registry or a user's environment.
const peer = `#!/usr/bin/env node
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
import {join} from "node:path";
const mode=process.env.TEST_SCENARIO;
const log=name=>appendFileSync(join(import.meta.dirname,"calls"),name+"\\n");
const source={window:"w",document:"opened",revision:"r1",path:null,dirty:true};
const part={id:"pin",part:"Pin",kind:"component",origin:"builtIn",subcircuit:false,location:{x:0,y:0},attributes:{label:"Y",output:"true"}};
const data={...source,circuit:"main",scope:"scope",snapshot:"snapshot",dependencies:"lib",main:"main",
  view:{circuit:"main",selection:[],instance:[]},circuits:["main"],items:mode==="ready"?[part,{...part,id:"chip",part:"RAM",attributes:{}}]:[part],next:null,
  proposals:{enabled:true,previewOnly:mode!=="old",pending:null}};
const original={...source,id:"1",dependencies:"lib",desktop:data.view,main:"main",circuits:[{name:"main",wires:[],components:[]}]};
const proposal={circuit:"main",id:"p",state:"private",document:"candidate:2",revision:"r2",scope:"draft"};
let checks=0,submitted=false;
for await (const line of createInterface({input:process.stdin})){
  const request=JSON.parse(line);
  if(request.op){
    log(request.op);
    let result;
    if(request.op==="windows")result=[source];
    else if(request.op==="change"){
      const {id,circuit}=request;
      if(id==="0123456789ab"){
        console.log(JSON.stringify({error:{code:"NOT_FOUND",message:"canvas"},sdkVersion:request.sdkVersion}));continue;
      }
      const version=(revision,xml)=>circuit ? {revision,xml} : {revision};
      result={id,kind:"change",window:"w",document:"opened",entry:"entry",label:"Cell",circuit,
        changedCircuits:["Cell"],currentChangedCircuits:["main"],before:version("old",null),
        after:version("edited","<circuit/>"),current:version("r1","<circuit/>")};
      if(id==="bbbbbbbbbbbb")result.id="another";
      if(id==="cccccccccccc")delete result.current.xml;
    }
    else if(request.op==="reference"&&request.id==="aaaaaaaaaaaa")
      result={...source,id:request.id,kind:"change",entry:"entry",label:"Cell",revision:"edited",status:mode==="inactive"?"inactive":"changed"};
    else if(request.op==="reference")result={...source,id:request.id,label:"Y",status:"current",root:"main",circuit:"main",selection:["pin"],instance:[]};
    else if(request.op==="attach")result=mode==="switch"?{...original,document:"other"}:original;
    else if(request.op==="replace"){
      const receipt={state:"applied",revision:"r2",saved:false,dirty:true,change:"VL#aaaaaaaaaaaa"};
      result=mode==="detached"?{detached:true,receipt}:mode==="malformed"?original:{...original,revision:"r2",receipt,document:"other"};
    }
    console.log(JSON.stringify({result,sdkVersion:request.sdkVersion}));continue;
  }
  const {method,id,params}=request;
  if(method==="notifications/initialized") continue;
  const send=result=>console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
  const reply=structuredContent=>send({structuredContent});
  if(method==="initialize"){send({protocolVersion:"2025-11-25"});continue;}
  const {name,arguments:args}=params;
  log(name+(args.action?":"+ (args.action.op||args.action):""));
  if(mode==="pending"){send({isError:true,content:[{text:"请先在工作台的外部连接中确认本次请求。"}]});continue;}
  if(name==="inspect_circuit"){
    checks++;
    if(mode==="stale" && checks>1){send({isError:true,content:[{text:"电路或视图已改变，请重新调用 inspect_circuit。"}]});continue;}
    if(mode==="identity" && checks>1){reply(args.offset?{...data,scope:"other"}:{...data,next:1});continue;}
    if(args.candidate){
      if(args.candidate!=="p"||submitted)process.exit(2);
      reply({...data,...proposal,snapshot:"candidate:snapshot",items:[{...part,attributes:{label:"Z",output:"true"}}]});
    }else reply(data);
  }else if(name==="propose_edits"){
    if(mode==="old"||!args.previewOnly||args.attributes[0].component!=="pin")process.exit(2);
    reply(proposal);
  }else if(name==="finish_preview"){
    if(args.candidate!=="p"||submitted)process.exit(2);
    submitted=true;reply({state:args.action==="submit"?"pending":"discarded",circuit:"main",id:"s"});
  }else if(name==="run_experiment"){
    if(args.action.op==="stop")reply({run:args.action.run,stopped:true});
    else if(args.action.op==="device"&&args.action.target.component==="chip")reply({run:"run",revision:"r1",ticks:0,engine:"rust",supported:true,values:[0,253]});
    else reply({run:"run",revision:"r1",ticks:0,clocked:false,signals:{Y:"1"},engine:"rust"});
  }else if(name==="point_to"){
    if(args.component!=="pin"||args.scope!=="scope")process.exit(2);
    reply({offered:true});
  }else process.exit(2);
}
`;
const unix = { skip: process.platform === "win32" };
async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "sdk-adapter-"));
  const app = join(folder, "adapter.mjs");
  testEnv(t, { VIBE_SDK_APP: app, TEST_SCENARIO: undefined });
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(app, peer, { mode: 0o700 });
  return {
    app,
    log: async () =>
      (await readFile(join(folder, "calls"), "utf8")).trim().split("\n"),
  };
}

test(
  "attach checks the opening, even when the revision still matches",
  unix,
  async (t) => {
    await fixture(t);
    process.env.TEST_SCENARIO = "switch";
    using client = new Client();
    await assert.rejects(client.attach({ window: "w" }), {
      code: "STALE_WORKSPACE",
    });
  },
);

test(
  "Project shortcuts select the referenced opening while Client.close also cancels pending attachments",
  unix,
  async (t) => {
    await fixture(t);
    process.env.TEST_SCENARIO = "ready";
    const [entry] = await Project.windows();
    const reference = await Project.reference("VL#0123456789ab");
    using doc = await Project.attach({ reference });
    assert.equal(doc.window, entry.window);
    assert.equal(doc.document, reference.document);
    assert.deepEqual(doc.referenced, reference);
    using client = new Client();
    const attachment = client.attach({ window: entry.window });
    client.close();
    await assert.rejects(attachment, { code: "CLOSED" });
    assert.equal(doc.closed, false);
    doc.close();
    await assert.rejects(doc.signals(), { code: "CLOSED" });
  },
);

test(
  "a successful receipt outlives a lost or changed branch; never retry automatically",
  unix,
  async (t) => {
    const { log } = await fixture(t);
    using client = new Client();
    for (const mode of ["detached", "switched", "malformed"]) {
      process.env.TEST_SCENARIO = mode;
      const doc = await client.attach({ window: "w" });
      if (mode === "malformed")
        await assert.rejects(doc.replace("xml"), { code: "PROTOCOL" });
      else
        assert.deepEqual(await doc.replace("xml"), {
          state: "applied",
          dirty: true,
          saved: false,
          revision: "r2",
          change: "VL#aaaaaaaaaaaa",
          detached: true,
        });
      await assert.rejects(doc.source(), { code: "CLOSED" });
    }
    assert.equal((await log()).filter((op) => op === "replace").length, 3);
  },
);

test(
  "a receipt identifies one edit, and only its reviewed current document can attach",
  unix,
  async (t) => {
    const { log } = await fixture(t);
    using client = new Client();
    const doc = await client.attach({ window: "w" });
    const receipt = await doc.replace("xml");
    assert.ok(receipt.change);
    const summary = await client.change(receipt.change);
    assert.deepEqual(summary.before, { revision: "old" });
    assert.deepEqual(summary.changedCircuits, ["Cell"]);
    assert.deepEqual(summary.currentChangedCircuits, ["main"]);
    const text = `看看〔增加输出 · ${receipt.change}〕`;
    const detail = await client.change(text, { circuit: "Cell" });
    assert.equal(detail.before.xml, null);
    assert.equal(detail.after.xml, "<circuit/>");
    assert.equal(detail.current.xml, "<circuit/>");
    const original = await client.reference(text);
    assert.equal(original.kind, "change");
    assert.equal(original.status, "changed");
    const current = await client.attach({ change: detail });
    assert.equal(current.revision, "r1");
    assert.equal(current.referenced, undefined);
    assert.deepEqual(await log(), [
      "windows",
      "attach",
      "replace",
      "change",
      "change",
      "reference",
      "reference",
      "windows",
      "attach",
    ]);
  },
);

test(
  "history refuses inactive, stale, conflicting and mixed references without an attach",
  unix,
  async (t) => {
    const { log } = await fixture(t);
    using client = new Client();
    const reference = "VL#aaaaaaaaaaaa";
    const change = await client.change(reference);
    await assert.rejects(client.attach({ reference }), { code: "REFERENCE" });
    await assert.rejects(client.attach({ change, reference }), TypeError);
    await assert.rejects(
      client.attach({ change, window: change.window }),
      TypeError,
    );
    await assert.rejects(client.change(reference + " 和 " + reference), {
      code: "AMBIGUOUS",
    });
    await assert.rejects(client.change("0123456789ab"), { code: "NOT_FOUND" });
    await assert.rejects(client.change("bbbbbbbbbbbb"), { code: "PROTOCOL" });
    await assert.rejects(client.change("cccccccccccc", { circuit: "Cell" }), {
      code: "PROTOCOL",
    });
    for (const edit of [
      { entry: "redo" },
      { document: "copy" },
      { window: "other" },
      { after: { revision: "unrelated" } },
      { current: { revision: change.after.revision } },
      { id: "0123456789ab" },
    ])
      await assert.rejects(client.attach({ change: { ...change, ...edit } }), {
        code: "STALE_WORKSPACE",
      });
    process.env.TEST_SCENARIO = "inactive";
    await assert.rejects(client.attach({ change }), {
      code: "STALE_WORKSPACE",
    });
    assert.ok(!(await log()).includes("attach"));
  },
);

test(
  "an invitation waits for approval and does not disclose it in failures",
  unix,
  async (t) => {
    const { app } = await fixture(t);
    const ticket = randomUUID();
    process.env.TEST_SCENARIO = "pending";
    // A regression that accepts the invitation must not keep the peer alive.
    const attempt = (id: string) =>
      Desktop.connect(app, id, { approvalTimeoutMs: 0 }).then((desk) =>
        desk.close(),
      );
    await assert.rejects(
      attempt(ticket),
      (e) =>
        e instanceof SDKError &&
        e.code === "APPROVAL_TIMEOUT" &&
        !String(e).includes(ticket),
    );
    await assert.rejects(attempt("invalid"), {
      code: "INVALID_ARGUMENT",
    });
    process.env.TEST_SCENARIO = "stale";
    using desk = await Desktop.connect(app, ticket);
    await assert.rejects(desk.inspect(), { code: "STALE" });
  },
);

test(
  "an older adapter cannot turn private work into a submission",
  unix,
  async (t) => {
    const { app, log } = await fixture(t);
    process.env.TEST_SCENARIO = "old";
    using desk = await Desktop.connect(app, randomUUID());
    const page = await desk.inspect();
    await assert.rejects(page.preview("Check a change"), {
      code: "UNSUPPORTED",
    });
    assert.deepEqual(await log(), ["inspect_circuit", "inspect_circuit"]);
  },
);

test(
  "paginated reads never splice together two design scopes",
  unix,
  async (t) => {
    const { app } = await fixture(t);
    process.env.TEST_SCENARIO = "identity";
    using desk = await Desktop.connect(app, randomUUID());
    await assert.rejects(desk.snapshot(), { code: "STALE" });
  },
);

test(
  "read-only experiments, location offers and exactly one review of a private change",
  unix,
  async (t) => {
    const { app, log } = await fixture(t);
    process.env.TEST_SCENARIO = "ready";
    using desk = await Desktop.connect(app, randomUUID());
    const page = await desk.inspect();
    await using doc = await desk.snapshot();
    const part = doc.main.pin("Y");
    const run = await doc.simulate();
    assert.equal(run.bits("Y"), "1");
    assert.deepEqual(
      await run.memory(doc.main.component("chip"), 4, 2),
      [0, 253],
    );
    await doc.show(part, { message: "Check this output" });
    const candidate = await page.preview("Rename", {
      attributes: new Map([[part, { label: "Z" }]]),
    });
    assert.equal(candidate.origin, "draft");
    assert.equal(candidate.main.pin("Z").id, part.id);
    await assert.rejects(candidate.show(candidate.main.pin("Z")), {
      code: "READ_ONLY",
    });
    assert.equal((await candidate.propose()).state, "pending");
    await assert.rejects(candidate.propose(), { code: "CLOSED" });
    await candidate.close();
    assert.equal(doc.main.pin("Y").label, "Y");
    await doc.close();
    await run.close();
    assert.deepEqual(
      (await log()).filter((op) => op !== "inspect_circuit"),
      [
        "run_experiment:start",
        "run_experiment:device",
        "point_to",
        "propose_edits",
        "finish_preview:submit",
        "run_experiment:stop",
      ],
    );
  },
);
