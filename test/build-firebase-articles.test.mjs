import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  getObsoleteArticleIds,
  loadFirebasePublicConfig,
  renderPage,
  updateBlog,
  updateSitemap,
  validateArticle
} from "../scripts/build-firebase-articles.mjs";

const validArticle = {
  slug: "family-flight-guide",
  title: "دليل السفر مع العائلة",
  description: "نصائح عملية للاستعداد للسفر مع العائلة والأطفال.",
  excerpt: "جهز وثائق الأسرة والأمتعة والمقاعد قبل الرحلة.",
  category: "السفر العائلي",
  content: "# استعد للرحلة\n\nنصائح **عملية** قبل السفر.\n\n<script>alert(1)</script>",
  status: "published",
  publishedAt: "2026-10-13T00:00:00.000Z",
  updatedAt: "2026-10-13T01:00:00.000Z"
};

test("validates Firestore article slugs and required SEO content", () => {
  assert.equal(validateArticle(validArticle.slug, validArticle).slug, validArticle.slug);
  assert.throws(() => validateArticle("../unsafe", validArticle), /lowercase ASCII slug/);
  assert.throws(() => validateArticle("different-slug", validArticle), /match its Firestore document ID/);
  assert.throws(() => validateArticle(validArticle.slug, { ...validArticle, description: "" }), /description/);
});

test("renders a static article with canonical metadata and sanitized Markdown", () => {
  const article = validateArticle(validArticle.slug, validArticle);
  const html = renderPage(article);

  assert.match(html, /rel="canonical" href="https:\/\/avam\.nexorastudio-eg\.com\/pages\/articles\/family-flight-guide\.html"/);
  assert.match(html, /<h1>دليل السفر مع العائلة<\/h1>/);
  assert.match(html, /نصائح <strong>عملية<\/strong> قبل السفر/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(jsonLd.length, 2);
  for (const [, json] of jsonLd) assert.doesNotThrow(() => JSON.parse(json));
});

test("renders a disclosed affiliate CTA at the selected position", () => {
  const article = validateArticle(validArticle.slug, {
    ...validArticle,
    content: "## البداية\n\nفقرة البداية.\n\n## التفاصيل\n\nفقرة التفاصيل.",
    affiliateUrl: "https://localrent.tpo.mx/1hRaQWdk",
    affiliateDescription: "قارن خيارات تأجير السيارات في وجهتك.",
    affiliateLabel: "استكشف السيارات المتاحة",
    affiliatePosition: "middle"
  });
  const html = renderPage(article);
  const paragraphEnd = html.indexOf("<p>فقرة البداية.</p>");
  const affiliateCtaStart = html.indexOf('<aside class="affiliate-cta"');
  const nextHeading = html.indexOf("<h2>التفاصيل</h2>");

  assert.ok(paragraphEnd < affiliateCtaStart);
  assert.ok(affiliateCtaStart < nextHeading);
  assert.match(html, /rel="sponsored nofollow noopener noreferrer"/);
  assert.match(html, /إفصاح: قد نحصل على عمولة/);
  assert.match(html, /https:\/\/localrent\.tpo\.mx\/1hRaQWdk/);
});

test("validates affiliate URLs, button labels, and placements", () => {
  assert.throws(
    () => validateArticle(validArticle.slug, {
      ...validArticle,
      affiliateUrl: "http://example.com",
      affiliateLabel: "زر العرض",
      affiliatePosition: "bottom"
    }),
    /affiliateUrl must use HTTPS/
  );
  assert.throws(
    () => validateArticle(validArticle.slug, {
      ...validArticle,
      affiliateUrl: "https://example.com",
      affiliatePosition: "bottom"
    }),
    /affiliateLabel/
  );
  assert.throws(
    () => validateArticle(validArticle.slug, {
      ...validArticle,
      affiliateUrl: "https://example.com",
      affiliateLabel: "زر العرض",
      affiliatePosition: "unsupported"
    }),
    /affiliatePosition/
  );
});

test("adds Firestore cards without removing static articles or existing guides", async () => {
  const blogPath = new URL("../pages/blog.html", import.meta.url);
  const blog = await readFile(blogPath, "utf8");
  const article = validateArticle(validArticle.slug, validArticle);
  const blogWithStaticArticle = blog.replace(
    "<!-- FIREBASE_ARTICLES_END -->",
    `      <article class="article-card"><a href="articles/flight-delay-fog-egypt.html">شبورة</a></article>\n      <!-- FIREBASE_ARTICLES_END -->`
  );
  const updated = updateBlog(blogWithStaticArticle, [article]);

  assert.match(updated, /articles\/family-flight-guide\.html/);
  assert.match(updated, /دليل السفر مع العائلة/);
  assert.match(updated, /articles\/egypt-iraq-visa-free-travel-2026\.html/);
  assert.match(updated, /<!-- FIREBASE_ARTICLES_END -->\s*<article class="article-card">[\s\S]*?href="articles\/flight-delay-fog-egypt\.html"/);
  assert.match(updated, /travel-guides\/dubai-from-riyadh\.html/);

  const collection = [...updated.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(([, body]) => JSON.parse(body))
    .find((item) => item["@type"] === "CollectionPage");
  assert.equal(collection.mainEntity.numberOfItems, collection.mainEntity.itemListElement.length);
  assert.ok(collection.mainEntity.itemListElement.some((item) => item.url.endsWith("/egypt-iraq-visa-free-travel-2026.html")));
});

test("only removes obsolete pages represented in the Firebase article section", async () => {
  const blogPath = new URL("../pages/blog.html", import.meta.url);
  const blog = await readFile(blogPath, "utf8");
  const withOldGeneratedArticle = blog.replace(
    "<!-- FIREBASE_ARTICLES_END -->",
    `      <article><a href="articles/old-firebase-article.html">Old</a></article>\n      <!-- FIREBASE_ARTICLES_END -->`
  );

  const currentlyPublished = [
    validArticle,
    { id: "how-to-choose-airplane-seat" },
    { id: "first-flight-preparation-guide" },
    { id: "travel-checklist-before-flight" },
    { id: "travel-day-airport-checklist" }
  ];
  assert.deepEqual(getObsoleteArticleIds(withOldGeneratedArticle, currentlyPublished), [
    "old-firebase-article"
  ]);
});

test("updates generated sitemap entries without removing static article URLs", async () => {
  const article = validateArticle(validArticle.slug, validArticle);
  const updated = updateSitemap(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://avam.nexorastudio-eg.com/</loc></url>
  <url>
    <loc>https://avam.nexorastudio-eg.com/pages/blog.html</loc>
    <lastmod>2026-01-01</lastmod>
  </url>
  <url><loc>https://avam.nexorastudio-eg.com/pages/articles/old-post.html</loc></url>
  <url><loc>https://avam.nexorastudio-eg.com/pages/articles/old-static-post.html</loc></url>
  <url><loc>https://avam.nexorastudio-eg.com/pages/articles/egypt-iraq-visa-free-travel-2026.html</loc></url>
  <url><loc>https://avam.nexorastudio-eg.com/pages/article.html?slug=old-query-post</loc></url>
</urlset>`,
    [article],
    ["old-post", "old-static-post"],
    ["old-static-post"]
  );

  assert.match(updated, /pages\/articles\/family-flight-guide\.html/);
  assert.match(updated, /pages\/articles\/old-static-post\.html/);
  assert.match(updated, /pages\/articles\/egypt-iraq-visa-free-travel-2026\.html/);
  assert.match(updated, /<lastmod>2026-10-13<\/lastmod>/);
  assert.match(updated, /<loc>https:\/\/avam\.nexorastudio-eg\.com\/pages\/blog\.html<\/loc>\s*<lastmod>2026-10-13<\/lastmod>/);
  assert.doesNotMatch(updated, /pages\/articles\/old-post\.html/);
  assert.doesNotMatch(updated, /pages\/article\.html\?slug=old-query-post/);
});

test("keeps a newer static blog update date when Firebase articles rebuild the sitemap", () => {
  const updated = updateSitemap(
    `<urlset>
  <url>
    <loc>https://avam.nexorastudio-eg.com/pages/blog.html</loc>
    <lastmod>2026-11-30</lastmod>
  </url>
</urlset>`,
    [validateArticle(validArticle.slug, validArticle)]
  );

  assert.match(updated, /pages\/blog\.html<\/loc>\s*<lastmod>2026-11-30<\/lastmod>/);
});

test("loads the public Firebase configuration without depending on the dashboard repository", () => {
  const config = loadFirebasePublicConfig();
  assert.ok(config.apiKey);
  assert.equal(config.projectId, "avam-admin-2026-eg");
});
