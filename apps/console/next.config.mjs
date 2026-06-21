/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@senu/ui", "@senu/core", "@senu/db"],
  webpack: (config) => {
    // The workspace packages (@senu/core, @senu/db) are authored TS-with-`.js`
    // import specifiers (NodeNext-style). Teach webpack to resolve a `.js`
    // specifier to the real `.ts`/`.tsx` source so `next build` matches the
    // tsc Bundler + vitest resolvers. Mirrors moduleResolution: Bundler.
    // (Ported from apps/pwa/next.config.mjs.)
    config.resolve.extensionAlias = {
      ...config.resolve.extensionAlias,
      ".js": [".ts", ".tsx", ".js", ".jsx"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};

export default nextConfig;
