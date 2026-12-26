// Cloudflare Worker for the Bristol Politics Show website. It does two jobs:
// downloads, and telling the Radio page what's on the stream.
//
// 1. Downloads
//
// Radio4All serves the MP3s cross-origin with no "save this" header, so a plain
// link just plays them. This Worker re-serves a file with a
// Content-Disposition: attachment header, which every browser obeys — so the
// site's Download buttons pop a proper save dialog everywhere.
//
// Deploy on Cloudflare's free Workers plan, then give the resulting
// *.workers.dev URL to wire into the website (DOWNLOAD_PROXY in _includes/player.html).
//
// Usage:  https://<worker-url>/?url=<radio4all mp3 url>&name=<filename.mp3>
//
// 2. What's on the radio
//
// The station publishes this, but its server doesn't let other websites read
// it. assets/js/on-air.js asks here instead and tidies the title for display.
//
// Usage:  https://<worker-url>/on-air  ->  {"title":"NTBCFMPS-full-show-18Dec26"}

const ALLOWED_PREFIX = "https://www.radio4all.net/files/";

const STATION_STATUS = "https://uk3.internet-radio.com/proxy/prsc/status-json.xsl";

async function onAir() {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/json; charset=utf-8",
  };
  try {
    // Kept for 15 seconds, so many visitors make only one request to the station.
    const upstream = await fetch(STATION_STATUS, {
      cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": 15, "300-599": 0 } },
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) throw new Error(`Station status ${upstream.status}`);
    const sources = [(await upstream.json()).icestats.source].flat().filter(Boolean);
    // Listeners hear the holding feed, /autodj, whenever /live is off the air.
    // A feed that is off the air is listed without a start time.
    const feed = ["/live", "/autodj"]
      .map((name) => sources.find((s) => String(s.listenurl).endsWith(name) && s.stream_start))
      .find(Boolean);
    const title = feed && feed.title != null ? String(feed.title) : null;
    return new Response(JSON.stringify({ title }), {
      headers: { ...headers, "Cache-Control": "public, max-age=15" },
    });
  } catch {
    return new Response(JSON.stringify({ error: "Station unavailable" }), {
      status: 502,
      headers: { ...headers, "Cache-Control": "no-store" },
    });
  }
}

export default {
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/on-air") return onAir();

    const target = searchParams.get("url");
    const name = (searchParams.get("name") || "bristol-politics-show.mp3").slice(0, 120);

    // Only proxy Radio4All audio — never act as an open proxy.
    if (!target || !target.startsWith(ALLOWED_PREFIX)) {
      return new Response("Not allowed", { status: 400 });
    }

    // Pass the Range header through so big downloads can resume / show progress.
    const range = request.headers.get("Range");
    const upstream = await fetch(target, { headers: range ? { Range: range } : {} });

    const headers = new Headers(upstream.headers);
    const asciiName = name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "");
    headers.set(
      "Content-Disposition",
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`
    );
    headers.set("Access-Control-Allow-Origin", "*");
    if (!headers.get("Content-Type")) headers.set("Content-Type", "audio/mpeg");

    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
