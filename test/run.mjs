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
if (process.argv[1]?.endsWith("run.mjs")) {
  await as(null, 8801, async (c) => { ok("Access未設定なら画面を出さない", (await c.get("/")).s === 403); ok("Access未設定ならデータも出さない", (await c.get("/api/state")).s === 403); ok("Access未設定なら書き込めない", (await c.post("/api/post", { kind: "notice", title: "x" })).s === 403); });
  await as("", 8802, async (c) => ok("メールが取れない人は入れない", (await c.get("/api/state")).s === 403));
  let ids = {};
  const HUB = base.vars.HUB_ORIGIN, H = { Origin: HUB, "Content-Type": "text/plain" };
  const P = (id, title, x = {}) => ({ id, kind: "doc", title, body: "", date: "2026-12-26", everyone: true, ...x }), people = [["a@a.example", "A社", true], ["b@b.example", "B社", true], ["c@c.example", "C社", false]].map(([email, company, active]) => ({ email, company, name: "社長", active }));
  await as("Boss@example.com", 8803, async (c) => {
    const push = (d, h = H) => c.post("/api/hub/push", d, h);
    ok("管理者は入れる（大文字小文字は区別しない）", (await c.state()).me.admin === true);
    ok("HUBから反映できる", (await push({ people, posts: [P("p-all", "全員向け"), P("p-only", "A社だけ", { everyone: false, audience: ["A@a.example"] })] })).s === 200);
    const r = await fetch(c.u + "/api/hub/state", { headers: { Origin: HUB } }); ok("HUBに返す許可", r.headers.get("access-control-allow-origin") === HUB && (await r.json()).posts.length === 2);
    for (const [n, h] of [["他のサイト", { Origin: "https://evil.example" }], ["送り元なし", { Origin: "" }], ["このページ自身", { Origin: c.u }]]) { const q = await push({ remove: ["p-all"] }, { ...H, ...h }); ok("反映を拒否：" + n, q.s === 403); }
    const e = await fetch(c.u + "/api/hub/state", { headers: { Origin: "https://evil.example" } }); ok("他のサイトには読ませない", e.status === 403 && !e.headers.get("access-control-allow-origin"));
    ok("古い編集の入口は無い", (await c.post("/api/post", { kind: "notice", title: "x" })).s === 404);
    ok("新しい種類とおすすめ", (await push({ posts: [P("p-art", "記事", { kind: "article", theme: "採用", pick: true }), P("p-vid", "動画", { kind: "video", url: "https://youtu.be/abc" })] })).s === 200 && (await c.state()).posts.find((p) => p.id === "p-art").pick === 1); await push({ remove: ["p-art", "p-vid"] });
    const gq = await push({ posts: [P("gd-1", "はじめに", { kind: "guide", theme: "本", path: ["章", "節"], ord: "001" })] }); ok("ガイドの階層", gq.s === 200 && (await c.state()).posts.find((p) => p.id === "gd-1").path === '["章","節"]'); await push({ remove: ["gd-1"] }); ok("止める：本の名前がないガイド", (await push({ posts: [P("gd-2", "x", { kind: "guide" })] })).s === 400);
    for (const [n, x] of [["宛先なし", { everyone: false, audience: [] }], ["宛先の指定漏れ", { everyone: undefined }], ["未登録の宛先", { everyone: false, audience: ["z@z.example"] }], ["全員と個人の両方", { audience: ["a@a.example"] }], ["危ないURL", { url: "javascript:alert(1)" }], ["日付のないイベント", { kind: "event", date: "" }]]) ok("止める：" + n, (await push({ posts: [P("p-new", "新しい", {}), P("p-bad", "x", x)] })).s === 400);
    ok("1件でも誤りがあれば何も変えない", (await c.state()).posts.length === 2);
    await push({ posts: [P("p-tmp", "取り下げる")] }); await push({ posts: [P("p-all", "全員向け（改）")], remove: ["p-tmp"] }); ok("上書きと取り下げ", (await c.state()).posts.map((p) => p.title).sort().join() === "A社だけ,全員向け（改）");
    ok("B社の見え方", (await c.state("?as=b@b.example")).posts.map((p) => p.title).join() === "全員向け（改）"); ids = { all: "p-all", a: "p-only" };
  });
  await as("a@a.example", 8804, async (c) => {
    const s = await c.state(); ok("A社は2件見える", s.posts.length === 2); ok("宛先・参加者は届かない", !JSON.stringify(s).includes("audience") && !JSON.stringify(s).includes("b.example") && !s.people.length);
    ok("他の人の見え方は使えない", (await c.get("/api/state?as=b@b.example")).s === 403);
    ok("社長は反映できない", (await c.post("/api/hub/push", { remove: [ids.all] }, H)).s === 403); ok("社長はHUB用の一覧を読めない", (await fetch(c.u + "/api/hub/state", { headers: { Origin: HUB } })).status === 403);
    ok("既読", (await c.post("/api/seen", { id: ids.all })).s === 200 && (await c.state()).seen.length === 1); ok("あとで読む", (await c.post("/api/save", { id: ids.all, on: true })).s === 200 && (await c.state()).saved.join() === ids.all && (await c.post("/api/save", { id: ids.all, on: false })).s === 200 && !(await c.state()).saved.length); const p = await c.get("/"); ok("画面とCSP", p.s === 200 && p.h.get("content-security-policy").includes("default-src 'none'"));
  });
  await as("b@b.example", 8805, async (c) => { const s = await c.state(); ok("B社にA社限定は出ない", s.posts.length === 1 && !JSON.stringify(s).includes("A社だけ")); ok("B社はA社限定を既読にもできない", (await c.post("/api/seen", { id: ids.a })).s === 404); ok("B社はA社限定を保存もできない", (await c.post("/api/save", { id: ids.a, on: true })).s === 404); ok("既読は人ごと", s.seen.length === 0); });
  await as("c@c.example", 8806, async (c) => ok("停止した人は入れない", (await c.get("/api/state")).s === 403 && (await c.get("/")).t.includes("招待が必要です")));
  await as("x@x.example", 8807, async (c) => ok("登録のない人は入れない", (await c.get("/")).s === 403));
  await as("boss@example.com", 8808, async (c) => ok("管理者の設定がなければ誰も管理者にならない", (await c.get("/api/state")).s === 403), "");
  console.log(bad ? bad + "件失敗" : "すべて通過"); process.exit(bad ? 1 : 0);
}
