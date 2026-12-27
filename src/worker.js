/* 正本は HUB（EdgeEver）のノート。ここは HUB から送られた公開分だけを見せる。
   Resource：ログインは Cloudflare Access（メールに届く確認コード）に任せ、
   ここでは「登録された人か」「その人宛てか」を毎回サーバー側で確かめる。
   Static Assets を使うと ctx.access が届かないため、画面のファイルもここから返す。 */
import html from "./index.html";
import css from "./style.css";
import client from "./client.txt";
import icon from "./icon.svg";
import touch from "./touch.png";

const KINDS = ["article", "doc", "video", "notice", "event", "qa", "guide"];
const HEAD = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https://i.ytimg.com; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
};
const send = (body, type, status = 200) => new Response(body, { status, headers: { ...HEAD, "Content-Type": type + "; charset=utf-8" } });
const json = (v, status = 200) => send(JSON.stringify(v), "application/json", status);
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const stop = (title, text, status = 403) => send(`<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="stylesheet" href="/style.css"><div class="in page"><h1>${esc(title)}</h1><p>${esc(text)}</p><div class="row"><a class="btn" href="/cdn-cgi/access/logout">別のメールでログインする</a></div></div></html>`, "text/html", status);

class Bad extends Error {}
const EMAIL = /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/;
const mail = (v) => { const e = String(v ?? "").trim().toLowerCase(); if (!EMAIL.test(e) || e.length > 200) throw new Bad("メールアドレスを確認してください"); return e; };
const text = (v, max) => { const s = typeof v === "string" ? v.trim() : ""; if (s.length > max) throw new Bad(`${max}文字以内にしてください`); return s; };
const list = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

let ready = null;
const setup = (db) => (ready ||= create(db).catch((e) => { ready = null; throw e; }));
async function create(db) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, last_seen TEXT NOT NULL DEFAULT '')"),
    db.prepare("CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', date TEXT NOT NULL DEFAULT '', time TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'draft', updated_at TEXT NOT NULL DEFAULT '')"),
    db.prepare("CREATE TABLE IF NOT EXISTS seen (email TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY (email, post_id))"),
    db.prepare("CREATE TABLE IF NOT EXISTS saved (email TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY (email, post_id))"),
  ]);
  /* 後から足した列。同時に2回走っても困らないようにする */
  const { results } = await db.prepare("PRAGMA table_info(posts)").all();
  for (const [k, t] of [["pick", "INTEGER NOT NULL DEFAULT 0"], ["path", "TEXT NOT NULL DEFAULT '[]'"], ["ord", "TEXT NOT NULL DEFAULT ''"]]) if (!results.some((c) => c.name === k)) try { await db.prepare(`ALTER TABLE posts ADD COLUMN ${k} ${t}`).run(); } catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
}

/* その人に見せてよい投稿だけ。宛先そのものはユーザーに返さない */
async function visible(db, email) {
  const { results } = await db.prepare("SELECT * FROM posts WHERE status = 'public'").all();
  return results.filter((p) => { const a = list(p.audience); return !a.length || a.includes(email); }).map(({ audience, status, updated_at, ...p }) => ({ ...p, only: list(audience).length > 0 }));
}
const savedBy = async (db, email) => (await db.prepare("SELECT post_id FROM saved WHERE email = ?").bind(email).all()).results.map((r) => r.post_id);
const seenBy = async (db, email) => (await db.prepare("SELECT post_id FROM seen WHERE email = ?").bind(email).all()).results.map((r) => r.post_id);

/* HUB から届いた1件を確かめる。known は宛先に使えるメール */
function readPost(d, known) {
  const p = { id: text(d.id, 40), kind: d.kind, title: text(d.title, 200), body: text(d.body, 100000), date: text(d.date, 10), time: text(d.time, 5), place: text(d.place, 200), url: text(d.url, 1000), theme: text(d.theme, 60) };
  const no = (m) => { throw new Bad(`「${p.title || "無題"}」：${m}`); };
  if (!/^[\w-]{4,40}$/.test(p.id)) no("番号がありません");
  if (!KINDS.includes(p.kind)) no("種類を確認してください");
  if (!p.title) no("タイトルを入れてください");
  if (p.date && !/^\d{4}-\d\d-\d\d$/.test(p.date)) no("日付を確認してください");
  if (p.time && !/^\d\d:\d\d$/.test(p.time)) no("時刻を確認してください");
  if (p.url) { let u; try { u = new URL(p.url); } catch {} if (u?.protocol !== "https:") no("URLはhttps://から入れてください"); }
  /* ガイドの階層：本の名前は theme、章の名前は path、並び順は ord */
  const path = (Array.isArray(d.path) ? d.path : []).map((x) => text(x, 100)).filter(Boolean), ord = text(d.ord, 60);
  if (path.length > 6 || (p.kind !== "guide" && path.length)) no("階層が深すぎます");
  if (p.kind === "guide" && !p.theme) no("どのガイドのページかがありません");
  if (p.kind === "event" && !p.date) no("開催日を入れてください");
  /* 限定のはずが全員に見える事故を防ぐ：「全員」と明示されていない限り、宛先が必要 */
  const to = [...new Set((Array.isArray(d.audience) ? d.audience : []).map(mail))];
  if (d.everyone !== true && !to.length) no("宛先がありません");
  if (d.everyone === true && to.length) no("宛先が「全員」と個人の両方になっています");
  if (to.some((e) => !known.has(e))) no("ユーザーに登録されていない宛先があります");
  return { ...p, path: JSON.stringify(path), ord, pick: d.pick === true ? 1 : 0, audience: JSON.stringify(to) };
}

/* HUB からの読み書き。他のサイトからは受け付けない */
async function hub(req, env, path) {
  const db = env.DB;
  if (req.method === "GET" && path === "/api/hub/state") {
    const [posts, people] = await Promise.all([db.prepare("SELECT * FROM posts WHERE status = 'public'").all(), db.prepare("SELECT * FROM people").all()]);
    return json({ posts: posts.results.map(({ status, updated_at, ...p }) => ({ ...p, audience: list(p.audience) })), people: people.results });
  }
  if (req.method !== "POST" || path !== "/api/hub/push") return json({ error: "見つかりません" }, 404);
  const d = await body(req, 900000), arr = (v, n) => { if (v === undefined) return []; if (!Array.isArray(v) || v.length > n) throw new Bad("件数が多すぎます"); return v; };
  const people = arr(d.people, 500).map((p) => ({ email: mail(p?.email), name: text(p?.name, 100), company: text(p?.company, 100), active: p?.active === true ? 1 : 0 }));
  const known = new Set([...(await db.prepare("SELECT email FROM people").all()).results.map((r) => r.email), ...people.map((p) => p.email)]);
  const posts = arr(d.posts, 500).map((p) => readPost(p || {}, known)), remove = arr(d.remove, 500).map((x) => text(x, 40)), q = [];
  /* 全部できるか、何も変えないかのどちらか */
  if (people.length) q.push(db.prepare("INSERT INTO people (email, name, company, active) SELECT value->>'email', value->>'name', value->>'company', value->>'active' FROM json_each(?) WHERE true ON CONFLICT(email) DO UPDATE SET name=excluded.name, company=excluded.company, active=excluded.active").bind(JSON.stringify(people)));
  if (posts.length) q.push(db.prepare("INSERT INTO posts (id, kind, title, body, date, time, place, url, theme, pick, path, ord, audience, status, updated_at) SELECT value->>'id', value->>'kind', value->>'title', value->>'body', value->>'date', value->>'time', value->>'place', value->>'url', value->>'theme', value->>'pick', value->>'path', value->>'ord', value->>'audience', 'public', ? FROM json_each(?) WHERE true ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, body=excluded.body, date=excluded.date, time=excluded.time, place=excluded.place, url=excluded.url, theme=excluded.theme, pick=excluded.pick, path=excluded.path, ord=excluded.ord, audience=excluded.audience, status=excluded.status, updated_at=excluded.updated_at").bind(new Date().toISOString(), JSON.stringify(posts)));
  if (remove.length) { const ids = JSON.stringify(remove); q.push(db.prepare("DELETE FROM posts WHERE id IN (SELECT value FROM json_each(?))").bind(ids), ...["seen", "saved"].map((t) => db.prepare(`DELETE FROM ${t} WHERE post_id IN (SELECT value FROM json_each(?))`).bind(ids))); }
  if (q.length) await db.batch(q);
  return json({ ok: true, posts: posts.length, people: people.length, removed: remove.length });
}
async function body(req, max) {
  const raw = await req.text(); if (raw.length > max) throw new Bad("内容が長すぎます");
  let d; try { d = JSON.parse(raw); } catch {} if (!d || typeof d !== "object") throw new Bad("内容を読み取れませんでした"); return d;
}

async function api(req, env, path, me) {
  const db = env.DB, m = req.method, url = new URL(req.url);
  if (m === "GET" && path === "/api/state") {
    const as = url.searchParams.get("as");
    if (as && !me.admin) return json({ error: "権限がありません" }, 403);
    if (me.admin && !as) {
      const [posts, people, seen, saved] = await Promise.all([db.prepare("SELECT * FROM posts WHERE status = 'public'").all(), db.prepare("SELECT * FROM people ORDER BY company, name").all(), seenBy(db, me.email), savedBy(db, me.email)]);
      return json({ me, posts: posts.results.map((p) => ({ ...p, audience: list(p.audience) })), people: people.results, seen, saved });
    }
    const who = as ? mail(as) : me.email;
    const people = me.admin ? (await db.prepare("SELECT * FROM people ORDER BY company, name").all()).results : [];
    return json({ me: { ...me, as: as ? who : "" }, posts: await visible(db, who), people, seen: await seenBy(db, who), saved: await savedBy(db, who) });
  }
  if (m !== "POST") return json({ error: "見つかりません" }, 404);
  /* 他のサイトからの書き込みを受け付けない */
  if (req.headers.get("Origin") !== url.origin || !(req.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "この操作は受け付けられません" }, 403);
  const d = await body(req, 2000);

  if (path === "/api/seen" || path === "/api/save") {
    const id = text(d.id, 40), ok = me.admin ? await db.prepare("SELECT id FROM posts WHERE id = ?").bind(id).first() : (await visible(db, me.email)).some((p) => p.id === id);
    if (!ok) return json({ error: "見つかりません" }, 404);
    const t = path === "/api/save" ? "saved" : "seen", off = t === "saved" && d.on !== true;
    await db.prepare(off ? "DELETE FROM saved WHERE email = ? AND post_id = ?" : `INSERT OR IGNORE INTO ${t} (email, post_id) VALUES (?, ?)`).bind(me.email, id).run(); return json({ ok: true });
  }
  return json({ error: "見つかりません" }, 404);
}

export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname, isApi = path.startsWith("/api/");
    const from = req.headers.get("Origin"), isHub = path.startsWith("/api/hub/"), trusted = !!env.HUB_ORIGIN && from === env.HUB_ORIGIN;
    const out = (res) => { if (isHub && trusted) { res.headers.set("Access-Control-Allow-Origin", from); res.headers.set("Access-Control-Allow-Credentials", "true"); } res.headers.set("Vary", "Origin"); return res; };
    return out(await this.handle(req, env, ctx, path, isApi, isHub, trusted));
  },
  async handle(req, env, ctx, path, isApi, isHub, trusted) {
    const deny = (t, x, s) => (isApi ? json({ error: x }, s || 403) : stop(t, x, s));
    try {
      if (path === "/style.css") return send(css, "text/css");
      if (path === "/favicon.svg" || path === "/favicon.ico") return send(icon, "image/svg+xml");
      if (path === "/apple-touch-icon.png") return new Response(touch, { headers: { ...HEAD, "Content-Type": "image/png" } });
      /* Access を通っていない要求には何も見せない。設定を忘れたまま公開しても中身は出ない */
      if (!ctx.access) return deny("準備中です", "ログインの設定（Cloudflare Access）がまだ有効になっていません。");
      const id = await ctx.access.getIdentity().catch(() => null), email = String(id?.email || "").trim().toLowerCase();
      if (!email) return deny("ログインを確認できません", "メールアドレスを確認できませんでした。もう一度ログインしてください。");
      const admin = String(env.ADMIN_EMAILS || "").toLowerCase().split(/[\s,]+/).filter(Boolean).includes(email);
      await setup(env.DB);
      const p = await env.DB.prepare("SELECT * FROM people WHERE email = ?").bind(email).first();
      if (!admin && !p?.active) return deny("招待が必要です", `${email} は登録されていません。担当者に連絡してください。`);
      if (isHub) return !trusted || !admin ? json({ error: "権限がありません" }, 403) : await hub(req, env, path);
      if (isApi) return await api(req, env, path, { email, name: p?.name || "", company: p?.company || "", admin });
      if (req.method !== "GET") return stop("見つかりません", "ページがありません。", 404);
      if (path === "/app.js") return send(client, "text/javascript");
      if (path !== "/") return stop("見つかりません", "ページがありません。", 404);
      const day = new Date().toISOString().slice(0, 10);
      if (p && p.last_seen !== day) ctx.waitUntil(env.DB.prepare("UPDATE people SET last_seen = ? WHERE email = ?").bind(day, email).run());
      return send(html, "text/html");
    } catch (e) {
      if (e instanceof Bad) return json({ error: e.message }, 400);
      console.error(e); return deny("表示できませんでした", "少し待ってから、もう一度開いてください。", 500);
    }
  },
};
