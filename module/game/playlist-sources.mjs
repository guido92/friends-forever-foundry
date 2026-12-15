const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const COMMONS_PREFIX = "commons-";
const AUDIO_EXT = /\.(?:aac|mp3|ogg|opus|wav|flac|m4a|webm)$/i;

const text = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";

function titleFromPath(path) {
  const filename = path.split("/").at(-1).replace(/\.[a-z0-9]+$/i, "");
  try { return decodeURIComponent(filename).replaceAll("_", " ").slice(0, 180); }
  catch { return filename.slice(0, 180); }
}

export function linkTrack(id, value, title) {
  const message = "Incolla un link HTTPS diretto a un file audio, per esempio .mp3 o .ogg.";
  let url;
  try { url = new URL(text(value, 2048)); }
  catch { throw new Error(message); }
  const host = url.hostname;
  if (url.protocol !== "https:" || url.username || url.password || url.port || !AUDIO_EXT.test(url.pathname)
    || !host.includes(".") || !/\.[a-z]+$/i.test(host) || /\.(?:localhost|local|internal|lan|test|invalid|onion)$/i.test(host)) {
    throw new Error(message);
  }
  url.hash = "";
  return { id, title: text(title, 180) || titleFromPath(url.pathname), path: url.href };
}

export function fileTrack(id, value) {
  const path = text(value, 2048);
  if (path.startsWith("https://")) return linkTrack(id, path);
  if (!AUDIO_EXT.test(path) || /[\\?#:]/.test(path) || path.startsWith("//") || /(?:^|\/)(?:\.|\.\.)(?:\/|$)/.test(path)) {
    throw new Error("Scegli un file audio dal selettore di Foundry.");
  }
  return { id, title: titleFromPath(path), path: path.replace(/^\//, "") };
}

function label(markup, limit) {
  if (typeof markup !== "string") return "";
  const plain = new DOMParser().parseFromString(markup, "text/html").body.textContent;
  return text(plain, limit);
}

function commonsAudioUrl(audio) {
  const candidates = [audio.url, ...(audio.derivatives ?? []).map((derivative) => derivative.src)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const url = new URL(candidate, COMMONS_API);
    if (url.hostname === "upload.wikimedia.org" && url.pathname.startsWith("/wikipedia/commons/") && AUDIO_EXT.test(url.pathname)) return url;
  }
  return null;
}

async function commons(parameters) {
  const params = new URLSearchParams({
    action: "query", format: "json", formatversion: "2", origin: "*", prop: "videoinfo",
    viprop: "url|mediatype|derivatives|extmetadata", viextmetadatafilter: "Artist|LicenseShortName", ...parameters,
  });
  try {
    const response = await fetch(`${COMMONS_API}?${params}`, {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error();
    return (data.query?.pages ?? []).sort((a, b) => a.index - b.index).flatMap((page) => {
      const audio = page.videoinfo?.[0];
      if (!Number.isSafeInteger(page.pageid) || audio?.mediatype !== "AUDIO") return [];
      try {
        const url = commonsAudioUrl(audio);
        if (!url) return [];
        const info = linkTrack(`${COMMONS_PREFIX}${page.pageid}`, url.href, titleFromPath(page.title.replace(/^File:/i, "")));
        return [{
          ...info, artist: label(audio.extmetadata?.Artist?.value, 120), license: label(audio.extmetadata?.LicenseShortName?.value, 90),
          source: "Wikimedia Commons", kind: "commons", creditUrl: `https://commons.wikimedia.org/?curid=${page.pageid}`,
        }];
      } catch { return []; }
    });
  } catch {
    throw new Error("Il catalogo audio è al momento irraggiungibile. Puoi aggiungere un link audio.");
  }
}

export async function searchCommons(query) {
  const value = text(query, 160);
  if (value.length < 2) return { tracks: [] };
  const tracks = await commons({ generator: "search", gsrnamespace: "6", gsrlimit: "15", gsrsearch: `${value} filetype:audio` });
  return { tracks };
}

export async function commonsTrack(id) {
  const pageId = id.slice(COMMONS_PREFIX.length);
  if (!id.startsWith(COMMONS_PREFIX) || !/^\d{1,15}$/.test(pageId)) throw new Error("Scegli un brano dal catalogo.");
  const tracks = await commons({ pageids: pageId });
  const track = tracks.find((entry) => entry.id === id);
  if (!track) throw new Error("Il brano scelto non è più disponibile.");
  return track;
}
