import type { MetadataRoute } from "next";
import { getBlogPosts } from "@/db/blog";
import { BASE_URL } from "@/lib/constants";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const blogs = (await getBlogPosts()).map((post) => ({
    url: `${BASE_URL}/blog/${post.slug}`,
    lastModified: post.metadata.publish_date,
  }));

  const routes = ["", "/blog", "/guestbook", "/work"].map((route) => ({
    url: `${BASE_URL}${route}`,
    lastModified: new Date().toISOString().split("T")[0],
  }));

  return [...routes, ...blogs];
}
