/* 起業家ポータル：ログインは Cloudflare Access（メールに届く確認コード）に任せ、
   ここでは「登録された人か」「その人宛てか」を毎回サーバー側で確かめる。
   Static Assets を使うと ctx.access が届かないため、画面のファイルもここから返す。 */
import html from "./index.html";
import css from "./style.css";
import client from "./client.txt";

const KINDS = ["notice", "event", "doc", "qa"];
const HEAD = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow",
};
const send = (body, type, status = 200) => new Response(body, { status, headers: { ...HEAD, "Content-Type": type + "; charset=utf-8" } });
const json = (v, status = 200) => send(JSON.stringify(v), "application/json", status);
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const stop = (title, text, status = 403) => send(`<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/style.css"><div class="in page"><h1>${esc(title)}</h1><p>${esc(text)}</p><div class="row"><a class="btn" href="/cdn-cgi/access/logout">別のメールでログインする</a></div></div></html>`, "text/html", status);

class Bad extends Error {}
const EMAIL = /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/;
const mail = (v) => { const e = String(v ?? "").trim().toLowerCase(); if (!EMAIL.test(e) || e.length > 200) throw new Bad("メールアドレスを確認してください"); return e; };
const text = (v, max) => { const s = typeof v === "string" ? v.trim() : ""; if (s.length > max) throw new Bad(`${max}文字以内にしてください`); return s; };
const list = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

let ready = null;
const setup = (db) => (ready ||= db.batch([
  db.prepare("CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, last_seen TEXT NOT NULL DEFAULT '')"),
  db.prepare("CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', date TEXT NOT NULL DEFAULT '', time TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'draft', updated_at TEXT NOT NULL DEFAULT '')"),
  db.prepare("CREATE TABLE IF NOT EXISTS seen (email TEXT NOT NULL, post_id TEXT NOT NULL, PRIMARY KEY (email, post_id))"),
]).catch((e) => { ready = null; throw e; }));

/* その人に見せてよい投稿だけ。宛先そのものは参加者に返さない */
async function visible(db, email) {
  const { results } = await db.prepare("SELECT * FROM posts WHERE status = 'public'").all();
  return results.filter((p) => { const a = list(p.audience); return !a.length || a.includes(email); }).map(({ audience, status, updated_at, ...p }) => ({ ...p, only: list(audience).length > 0 }));
}
const seenBy = async (db, email) => (await db.prepare("SELECT post_id FROM seen WHERE email = ?").bind(email).all()).results.map((r) => r.post_id);

async function readPost(db, d) {
  if (!KINDS.includes(d.kind)) throw new Bad("種類を選んでください");
  const p = { id: d.id ? text(d.id, 40) : "p" + crypto.randomUUID().replace(/-/g, "").slice(0, 20), kind: d.kind, title: text(d.title, 200), body: text(d.body, 20000), date: text(d.date, 10), time: text(d.time, 5), place: text(d.place, 200), url: text(d.url, 1000), theme: text(d.theme, 60), status: d.status === "public" ? "public" : "draft" };
  if (!p.title) throw new Bad("タイトルを入れてください");
  if (p.date && !/^\d{4}-\d\d-\d\d$/.test(p.date)) throw new Bad("日付を確認してください");
  if (p.time && !/^\d\d:\d\d$/.test(p.time)) throw new Bad("時刻を確認してください");
  if (p.url) { let u; try { u = new URL(p.url); } catch {} if (u?.protocol !== "https:") throw new Bad("URLはhttps://から入れてください"); }
  if (p.kind === "event" && p.status === "public" && !p.date) throw new Bad("開催日を入れてください");
  const to = [...new Set((Array.isArray(d.audience) ? d.audience : []).map(mail))];
  /* 限定のはずが全員に見える事故を防ぐ：宛先を選ぶと言って1人も選んでいなければ止める */
  if (d.limited && !to.length) throw new Bad("宛先を1人以上選んでください");
  if (to.length) { const known = new Set((await db.prepare("SELECT email FROM people").all()).results.map((r) => r.email)); if (to.some((e) => !known.has(e))) throw new Bad("登録されていない宛先があります"); }
  p.audience = JSON.stringify(to); return p;
}

async function api(req, env, path, me) {
  const db = env.DB, m = req.method, url = new URL(req.url);
  if (m === "GET" && path === "/api/state") {
    const as = url.searchParams.get("as");
    if (as && !me.admin) return json({ error: "権限がありません" }, 403);
    if (me.admin && !as) {
      const [posts, people, seen] = await Promise.all([db.prepare("SELECT * FROM posts").all(), db.prepare("SELECT * FROM people ORDER BY company, name").all(), seenBy(db, me.email)]);
      return json({ me, posts: posts.results.map((p) => ({ ...p, audience: list(p.audience) })), people: people.results, seen });
    }
    const who = as ? mail(as) : me.email;
    return json({ me: { ...me, as: as ? who : "" }, posts: await visible(db, who), people: [], seen: await seenBy(db, who) });
  }
  if (m !== "POST") return json({ error: "見つかりません" }, 404);
  /* 他のサイトからの書き込みを受け付けない */
  if (req.headers.get("Origin") !== url.origin || !(req.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "この操作は受け付けられません" }, 403);
  const raw = await req.text(); if (raw.length > 100000) throw new Bad("内容が長すぎます");
  let d; try { d = JSON.parse(raw); } catch { throw new Bad("内容を読み取れませんでした"); } if (!d || typeof d !== "object") throw new Bad("内容を読み取れませんでした");

  if (path === "/api/seen") {
    const id = text(d.id, 40), ok = me.admin ? await db.prepare("SELECT id FROM posts WHERE id = ?").bind(id).first() : (await visible(db, me.email)).some((p) => p.id === id);
    if (!ok) return json({ error: "見つかりません" }, 404);
    await db.prepare("INSERT OR IGNORE INTO seen (email, post_id) VALUES (?, ?)").bind(me.email, id).run(); return json({ ok: true });
  }
  if (!me.admin) return json({ error: "権限がありません" }, 403);
  const now = new Date().toISOString();
  if (path === "/api/post") {
    const p = await readPost(db, d);
    await db.prepare("INSERT INTO posts (id, kind, title, body, date, time, place, url, theme, audience, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, body=excluded.body, date=excluded.date, time=excluded.time, place=excluded.place, url=excluded.url, theme=excluded.theme, audience=excluded.audience, status=excluded.status, updated_at=excluded.updated_at")
      .bind(p.id, p.kind, p.title, p.body, p.date, p.time, p.place, p.url, p.theme, p.audience, p.status, now).run();
    return json({ ok: true, id: p.id });
  }
  if (path === "/api/post/delete") { const id = text(d.id, 40); await db.batch([db.prepare("DELETE FROM posts WHERE id = ?").bind(id), db.prepare("DELETE FROM seen WHERE post_id = ?").bind(id)]); return json({ ok: true }); }
  if (path === "/api/person") {
    await db.prepare("INSERT INTO people (email, name, company, active) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET name=excluded.name, company=excluded.company, active=excluded.active")
      .bind(mail(d.email), text(d.name, 100), text(d.company, 100), d.active === false || d.active === 0 ? 0 : 1).run();
    return json({ ok: true });
  }
  return json({ error: "見つかりません" }, 404);
}

export default {
  async fetch(req, env, ctx) {
    const path = new URL(req.url).pathname, isApi = path.startsWith("/api/");
    const deny = (t, x, s) => (isApi ? json({ error: x }, s || 403) : stop(t, x, s));
    try {
      if (path === "/style.css") return send(css, "text/css");
      /* Access を通っていない要求には何も見せない。設定を忘れたまま公開しても中身は出ない */
      if (!ctx.access) return deny("準備中です", "ログインの設定（Cloudflare Access）がまだ有効になっていません。");
      const id = await ctx.access.getIdentity().catch(() => null), email = String(id?.email || "").trim().toLowerCase();
      if (!email) return deny("ログインを確認できません", "メールアドレスを確認できませんでした。もう一度ログインしてください。");
      const admin = String(env.ADMIN_EMAILS || "").toLowerCase().split(/[\s,]+/).filter(Boolean).includes(email);
      await setup(env.DB);
      const p = await env.DB.prepare("SELECT * FROM people WHERE email = ?").bind(email).first();
      if (!admin && !p?.active) return deny("招待が必要です", `${email} は登録されていません。担当者に連絡してください。`);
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
