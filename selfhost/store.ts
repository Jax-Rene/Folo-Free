import { DatabaseSync } from "node:sqlite"

import type { Outline } from "./feeds.ts"
import { download, parseFeed, Problem, publicUrl } from "./feeds.ts"

export type Feed = Outline & {
  id: number
  site: string
  checked: string | null
  error: string | null
  created: string
}
export type Article = {
  id: number
  guid: string
  feed: number
  title: string
  content: string
  url: string
  description: string
  author: string
  published: string
  inserted: string
  seen: number
  saved: string | null
}
export const now = () => new Date().toISOString()
export type Query = {
  feedId?: string
  feedIdList?: string[]
  view?: number
  isCollection?: boolean
  read?: boolean
  sortOrder?: string
  publishedBefore?: string
  publishedAfter?: string
  limit?: number
  startTime?: number
  endTime?: number
  insertedBefore?: number
}
export function feedInfo(f: Feed) {
  return {
    id: String(f.id),
    title: f.title,
    url: f.url,
    siteUrl: f.site,
    image: `/local/icon/${f.id}`,
    description: "",
    type: "rss",
    createdAt: f.created,
    updatedAt: f.checked || f.created,
    errorAt: f.error ? f.checked : null,
    errorMessage: f.error,
    ownerUserId: null,
  }
}
export function subscription(f: Feed) {
  return {
    feedId: String(f.id),
    feeds: feedInfo(f),
    view: 0,
    userId: "10001",
    title: f.title,
    category: f.category || null,
    createdAt: f.created,
    isPrivate: false,
    hideFromTimeline: false,
  }
}
export function article(a: Article, f: Feed, withContent = false) {
  return {
    read: Boolean(a.seen),
    view: 0,
    from: [String(f.id)],
    feeds: feedInfo(f),
    collections: a.saved ? { createdAt: a.saved } : undefined,
    entries: {
      id: String(a.id),
      guid: a.guid,
      title: a.title,
      url: a.url || f.site,
      description: a.description,
      content: withContent ? a.content : undefined,
      publishedAt: a.published,
      insertedAt: a.inserted,
      updatedAt: a.inserted,
      author: a.author || null,
      media: null,
      attachments: null,
    },
  }
}
export async function pool<T>(rows: T[], job: (row: T) => Promise<void>) {
  const queue = rows.values()
  await Promise.all(
    Array.from({ length: Math.min(4, rows.length) }, async () => {
      for (const row of queue) await job(row)
    }),
  )
}
export class Store {
  db: DatabaseSync
  fetchSource: typeof download
  refreshing = new Map<string, Promise<Feed>>()
  constructor(file: string, fetchSource = download) {
    this.fetchSource = fetchSource
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS feeds(id INTEGER PRIMARY KEY AUTOINCREMENT,url TEXT NOT NULL UNIQUE,title TEXT NOT NULL,site TEXT NOT NULL,category TEXT NOT NULL,created TEXT NOT NULL,checked TEXT,error TEXT);
      CREATE TABLE IF NOT EXISTS articles(id INTEGER PRIMARY KEY AUTOINCREMENT,feed INTEGER REFERENCES feeds(id) ON DELETE CASCADE,guid TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,content TEXT NOT NULL,description TEXT NOT NULL,author TEXT NOT NULL,published TEXT NOT NULL,inserted TEXT NOT NULL,seen INTEGER DEFAULT 0,saved TEXT,UNIQUE(feed,guid));
      INSERT INTO sqlite_sequence(name,seq) SELECT 'feeds',1000000000000 WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='feeds');
      INSERT INTO sqlite_sequence(name,seq) SELECT 'articles',2000000000000 WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='articles');
      CREATE INDEX IF NOT EXISTS timeline ON articles(published DESC);
      CREATE INDEX IF NOT EXISTS unread ON articles(feed,seen);
      CREATE TABLE IF NOT EXISTS media(key TEXT PRIMARY KEY,url TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(tab TEXT PRIMARY KEY,payload TEXT,updated TEXT);
      CREATE TABLE IF NOT EXISTS ai(key TEXT PRIMARY KEY,entry INTEGER REFERENCES articles(id) ON DELETE CASCADE,result TEXT NOT NULL);
    `)
  }
  transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = fn()
      this.db.exec("COMMIT")
      return result
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
  feeds() {
    return this.db.prepare("SELECT * FROM feeds ORDER BY category,title").all() as Feed[]
  }
  feed(id: string | number) {
    const f = this.db.prepare("SELECT * FROM feeds WHERE id=?").get(id) as Feed | undefined
    if (!f) throw new Problem(404, "Unknown feed")
    return f
  }
  entry(id: string | number) {
    const row = this.db.prepare("SELECT * FROM articles WHERE id=?").get(id) as Article | undefined
    if (!row) throw new Problem(404, "Unknown article")
    return row
  }
  counts(): Record<string, number> {
    return Object.fromEntries(
      this.db
        .prepare(
          "SELECT f.id, count(a.id) n FROM feeds f LEFT JOIN articles a ON a.feed=f.id AND a.seen=0 GROUP BY f.id",
        )
        .all()
        .map((r) => [r.id, Number(r.n)]),
    )
  }
  async subscribe(row: Outline, existing?: Feed) {
    const url = publicUrl(row.url)
    if (
      !existing &&
      (this.refreshing.has(url) || this.db.prepare("SELECT id FROM feeds WHERE url=?").get(url))
    )
      throw new Problem(409, "Already subscribed")
    const active = this.refreshing.get(url)
    if (active) return active
    const work = this.load({ ...row, url }, existing)
    this.refreshing.set(url, work)
    try {
      return await work
    } catch (e) {
      const err = e instanceof Problem ? e : new Problem(502, "Source unavailable or timed out")
      if (existing)
        this.db
          .prepare("UPDATE feeds SET error=?,checked=? WHERE id=?")
          .run(err.message, now(), existing.id)
      throw err
    } finally {
      this.refreshing.delete(url)
    }
  }
  async load(row: Outline, existing?: Feed) {
    const response = await this.fetchSource(row.url)
    const parsed = await parseFeed(response.bytes.toString("utf8"), response.url)
    return this.transaction(() => {
      const time = now()
      const id =
        existing?.id ??
        Number(
          this.db
            .prepare("INSERT INTO feeds(url,title,site,category,created) VALUES(?,?,?,?,?)")
            .run(row.url, row.title || parsed.title, parsed.site, row.category, time)
            .lastInsertRowid,
        )
      this.feed(id)
      this.db
        .prepare("UPDATE feeds SET checked=?,error=NULL,site=? WHERE id=?")
        .run(time, parsed.site, id)
      const insert = this.db
        .prepare(`INSERT INTO articles(feed,guid,title,url,content,description,author,published,inserted) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(feed,guid) DO UPDATE SET title=excluded.title,url=excluded.url,content=excluded.content,description=excluded.description,author=excluded.author`)
      let offset = 0
      for (const a of parsed.items)
        insert.run(
          id,
          a.guid,
          a.title,
          a.url,
          a.content,
          a.description,
          a.author,
          a.published ?? new Date(Date.now() - offset++).toISOString(),
          time,
        )
      const add = this.db.prepare("INSERT OR IGNORE INTO media VALUES(?,?)")
      for (const [key, url] of parsed.images) add.run(key, url)
      return this.feed(id)
    })
  }
  async refresh(rows = this.feeds()) {
    const failed: number[] = []
    await pool(rows, async (f) => {
      try {
        await this.subscribe(f, f)
      } catch {
        failed.push(f.id)
      }
    })
    return { total: rows.length, failed }
  }
  filter(q: Query) {
    const where = ["1"],
      args: (string | number)[] = []
    const condition = (sql: string, value: string | number) => {
      where.push(sql)
      args.push(value)
    }
    if (q.view !== undefined && q.view !== -1 && q.view !== 0) where.push("0")
    if (q.feedId) condition("feed=?", q.feedId)
    if (q.feedIdList)
      condition(
        "feed IN (SELECT value FROM json_each(?))",
        JSON.stringify(q.feedIdList.map(Number)),
      )
    if (typeof q.read === "boolean") condition("seen=?", Number(q.read))
    if (q.isCollection) where.push("saved IS NOT NULL")
    if (q.startTime) condition("published>=?", new Date(q.startTime).toISOString())
    if (q.endTime) condition("published<=?", new Date(q.endTime).toISOString())
    if (q.insertedBefore) condition("inserted<=?", new Date(q.insertedBefore).toISOString())
    const column = q.isCollection ? "saved" : "published"
    if (q.publishedAfter) condition(`${column}<?`, q.publishedAfter)
    if (q.publishedBefore) condition(`${column}>?`, q.publishedBefore)
    return { where: where.join(" AND "), args, column }
  }
  list(q: Query) {
    const { where, args, column } = this.filter(q)
    const order = q.sortOrder === "asc" ? "ASC" : "DESC"
    const limit = Math.max(1, Math.min(Number(q.limit) || 20, 100))
    const select = `SELECT id,guid,feed,title,url,description,author,published,inserted,seen,saved FROM articles WHERE ${where}`
    const rows = this.db
      .prepare(`${select} ORDER BY ${column} ${order},id ${order} LIMIT ?`)
      .all(...args, limit) as Article[]
    // Folo paginates by timestamp alone. Do not split a group of equal timestamps.
    const tail = rows.at(-1)
    if (tail && rows.length === limit) {
      const rest = this.db
        .prepare(
          `${select} AND ${column}=? AND id ${order === "ASC" ? ">" : "<"} ? ORDER BY id ${order}`,
        )
        .all(...args, q.isCollection ? tail.saved : tail.published, tail.id) as Article[]
      rows.push(...rest)
    }
    const feeds = new Map(this.feeds().map((f) => [f.id, f]))
    return rows.map((a) => article(a, feeds.get(a.feed)!))
  }
  markAll(q: Query) {
    const { where, args } = this.filter({ ...q, read: false })
    const changed = this.db
      .prepare(`UPDATE articles SET seen=1 WHERE ${where} RETURNING feed`)
      .all(...args)
    const read: Record<string, number> = {}
    for (const { feed } of changed) read[String(feed)] = (read[String(feed)] ?? 0) + 1
    return { read }
  }
}
