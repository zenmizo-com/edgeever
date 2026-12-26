// 実行: node test/run.mjs  （wrangler dev を本人ごとに立ち上げ、見える範囲を確かめる）
import { spawn } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const base = JSON.parse(fs.readFileSync("wrangler.jsonc", "utf8").replace(/^\s*\/\/.*$/gm, "")), db = fs.mkdtempSync(path.join(os.tmpdir(), "portal-"));
let bad = 0; const ok = (n, v) => { console.log(v ? "ok" : "NG", n); if (!v) bad++; };
export async function as(email, port, fn, admins = "boss@example.com") {
  const f = `wrangler.test-${port}.json`; fs.writeFileSync(f, JSON.stringify({ ...base, ...(email === null ? {} : { access: { dev: { aud: "t", ...(email ? { identity: { email } } : {}) } } }) }));
  const p = spawn("npx", ["wrangler", "dev", "-c", f, "--port", port, "--persist-to", db, "--var", "ADMIN_EMAILS:" + admins], { detached: true, env: { ...process.env, CI: "1", HTTPS_PROXY: "", HTTP_PROXY: "", https_proxy: "", http_proxy: "" } }); let log = ""; p.stdout.on("data", (d) => (log += d)); p.stderr.on("data", (d) => (log += d));
  const u = `http://localhost:${port}`; for (let i = 0; i < 120; i++) { try { await fetch(u + "/style.css"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } if (i === 119) console.log(log.slice(-1500)); }
  const get = (x) => fetch(u + x).then(async (r) => ({ s: r.status, t: await r.text(), h: r.headers })), post = (x, d, h = {}) => fetch(u + x, { method: "POST", headers: { Origin: u, "Content-Type": "application/json", ...h }, body: JSON.stringify(d) }).then(async (r) => ({ s: r.status, v: await r.json().catch(() => ({})) }));
  try { await fn({ u, get, post, state: async (q = "") => JSON.parse((await get("/api/state" + q)).t) }); } finally { try { process.kill(-p.pid); } catch {} fs.unlinkSync(f); }
}
if (process.argv[1].endsWith("run.mjs")) {
  await as(null, 8801, async (c) => { ok("Access未設定なら画面を出さない", (await c.get("/")).s === 403); ok("Access未設定ならデータも出さない", (await c.get("/api/state")).s === 403); ok("Access未設定なら書き込めない", (await c.post("/api/post", { kind: "notice", title: "x" })).s === 403); });
  await as("", 8802, async (c) => ok("メールが取れない人は入れない", (await c.get("/api/state")).s === 403));
  let ids = {};
  await as("Boss@example.com", 8803, async (c) => {
    ok("管理者は入れる（大文字小文字は区別しない）", (await c.state()).me.admin === true);
    for (const [e, co] of [["a@a.example", "A社"], ["b@b.example", "B社"], ["c@c.example", "C社"]]) ok("登録 " + co, (await c.post("/api/person", { email: e, company: co, name: "社長" })).s === 200);
    ids.all = (await c.post("/api/post", { kind: "notice", title: "全員向け", status: "public", date: "2026-12-26" })).v.id;
    ids.a = (await c.post("/api/post", { kind: "doc", title: "A社だけ", status: "public", limited: true, audience: ["A@a.example"] })).v.id;
    ids.d = (await c.post("/api/post", { kind: "doc", title: "下書き", status: "draft" })).v.id;
    ok("宛先なしの限定公開は止める", (await c.post("/api/post", { kind: "doc", title: "x", status: "public", limited: true, audience: [] })).s === 400);
    ok("未登録の宛先は止める", (await c.post("/api/post", { kind: "doc", title: "x", status: "public", audience: ["z@z.example"] })).s === 400);
    ok("危ないURLは止める", (await c.post("/api/post", { kind: "doc", title: "x", status: "public", url: "javascript:alert(1)" })).s === 400);
    ok("他サイトからの書き込みを拒否", (await c.post("/api/post", { kind: "notice", title: "x" }, { Origin: "https://evil.example" })).s === 403);
    ok("フォーム形式の書き込みを拒否", (await c.post("/api/post", { kind: "notice", title: "x" }, { "Content-Type": "text/plain" })).s === 403);
    ok("B社の見え方", (await c.state("?as=b@b.example")).posts.map((p) => p.title).join() === "全員向け"); ok("停止", (await c.post("/api/person", { email: "c@c.example", company: "C社", active: false })).s === 200);
  });
  await as("a@a.example", 8804, async (c) => {
    const s = await c.state(); ok("A社は2件見える", s.posts.length === 2); ok("下書き・宛先・参加者は届かない", !JSON.stringify(s).includes("下書き") && !JSON.stringify(s).includes("audience") && !JSON.stringify(s).includes("b.example") && !s.people.length);
    ok("他の人の見え方は使えない", (await c.get("/api/state?as=b@b.example")).s === 403);
    for (const x of ["/api/post", "/api/post/delete", "/api/person"]) ok("書き込めない " + x, (await c.post(x, { id: ids.all, kind: "notice", title: "x", email: "a@a.example" })).s === 403);
    ok("既読", (await c.post("/api/seen", { id: ids.all })).s === 200 && (await c.state()).seen.length === 1); const p = await c.get("/"); ok("画面とCSP", p.s === 200 && p.h.get("content-security-policy").includes("default-src 'none'"));
  });
  await as("b@b.example", 8805, async (c) => { const s = await c.state(); ok("B社にA社限定は出ない", s.posts.length === 1 && !JSON.stringify(s).includes("A社だけ")); ok("B社はA社限定を既読にもできない", (await c.post("/api/seen", { id: ids.a })).s === 404); ok("既読は人ごと", s.seen.length === 0); });
  await as("c@c.example", 8806, async (c) => ok("停止した人は入れない", (await c.get("/api/state")).s === 403 && (await c.get("/")).t.includes("招待が必要です")));
  await as("x@x.example", 8807, async (c) => ok("登録のない人は入れない", (await c.get("/")).s === 403));
  await as("boss@example.com", 8808, async (c) => ok("管理者の設定がなければ誰も管理者にならない", (await c.get("/api/state")).s === 403), "");
  console.log(bad ? bad + "件失敗" : "すべて通過"); process.exit(bad ? 1 : 0);
}
