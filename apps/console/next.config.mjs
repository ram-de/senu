/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@senu/ui", "@senu/core", "@senu/db"],
};

export default nextConfig;
