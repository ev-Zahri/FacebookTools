// Universal fallback DOM parser for any web page (OpenGraph + JSON-LD + Visible Media)

(() => {
  function sanitizeFolderName(name) {
    if (!name) return "web_metadata";
    return (
      name
        .replace(/[/\\?%*:|"<>]/g, "-")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "web_metadata"
    );
  }

  function resolveUrl(rawUrl, pageUrl = "") {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return null;
    try {
      const base = pageUrl || (typeof window !== "undefined" ? window.location.href : undefined);
      const u = base ? new URL(trimmed, base) : new URL(trimmed);
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    } catch (_) {}
    return null;
  }

  function extractTitle(doc = document) {
    const h1 = doc.querySelector("h1");
    if (h1 && h1.textContent.trim()) return h1.textContent.trim();

    const og = doc.querySelector('meta[property="og:title"]');
    if (og && og.getAttribute("content")) return og.getAttribute("content").trim();

    if (doc.title) return doc.title.trim();
    return "Web Content";
  }

  function extractDescription(doc = document) {
    const og = doc.querySelector('meta[property="og:description"], meta[name="description"]');
    if (og && og.getAttribute("content")) return og.getAttribute("content").trim();

    const paragraphs = Array.from(doc.querySelectorAll("article p, main p, p"))
      .map((p) => p.textContent.replace(/\s+/g, " ").trim())
      .filter((t) => t.length >= 25)
      .slice(0, 6);
    return paragraphs.join("\n\n");
  }

  function extractMediaImages(doc = document, pageUrl = "") {
    const imageSet = new Set();

    const ogImg = doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
    if (ogImg) {
      const resolved = resolveUrl(ogImg.getAttribute("content"), pageUrl);
      if (resolved) imageSet.add(resolved);
    }

    Array.from(doc.querySelectorAll("img")).forEach((img) => {
      if (img.closest("header, nav, footer")) return;
      const rect = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0 && (rect.width < 90 || rect.height < 90)) return;
      const alt = (img.getAttribute("alt") || "").toLowerCase();
      if (alt.includes("avatar") || alt.includes("logo") || alt.includes("icon")) return;

      const resolved =
        resolveUrl(img.getAttribute("src"), pageUrl) ||
        resolveUrl(img.getAttribute("data-src"), pageUrl);
      if (resolved) imageSet.add(resolved);
    });

    return Array.from(imageSet).slice(0, 50);
  }

  function parseAll(doc = document, pageUrl = "") {
    const title = extractTitle(doc);
    const description = extractDescription(doc);
    const images = extractMediaImages(doc, pageUrl);
    const folderName = sanitizeFolderName(title);

    const savedImageFiles = images.map((url, idx) => {
      let ext = ".jpg";
      try {
        const p = new URL(url).pathname.toLowerCase();
        if (p.endsWith(".webp")) ext = ".webp";
        else if (p.endsWith(".png")) ext = ".png";
      } catch (_) {}
      return `media_${String(idx + 1).padStart(2, "0")}${ext}`;
    });

    const reviews =
      description || images.length > 0
        ? [
            {
              index: 1,
              id: "generic_1",
              author: "Konten Halaman",
              date: new Date().toISOString().slice(0, 10),
              rating: 5,
              variation: "",
              comment: description || title,
              images,
              savedImageFiles,
            },
          ]
        : [];

    return {
      success: true,
      platform: "generic",
      productName: title,
      productDescription: description,
      pageUrl: pageUrl || (typeof window !== "undefined" ? window.location?.href || "" : ""),
      folderName,
      reviews,
      totalReviews: reviews.length,
      totalImages: images.length,
      extractedAt: new Date().toISOString(),
    };
  }

  function parseHtmlString(htmlString, pageUrl = "") {
    if (!htmlString || typeof htmlString !== "string") {
      throw new Error("HTML string kosong.");
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, "text/html");
    return parseAll(doc, pageUrl);
  }

  const GenericParser = {
    sanitizeFolderName,
    parseAll,
    parseHtmlString,
  };

  if (typeof window !== "undefined") {
    window.GenericParser = GenericParser;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = GenericParser;
  }
})();

