import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'sum-pepe-7308.vercel.app' }],
        destination: 'https://TU-NUEVO-LINK.vercel.app/:path*',
        permanent: false,
      },
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'sum-mu-silk.vercel.app' }],
        destination: 'https://TU-NUEVO-LINK.vercel.app/:path*',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
