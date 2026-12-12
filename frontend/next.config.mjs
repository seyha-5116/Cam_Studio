/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  images: { unoptimized: true },
  // v3.0: uploads of full movies and long AI verify/repair calls go through
  // the /backend-proxy rewrite. The default proxy timeout killed them and
  // the UI reported a misleading "port 8000" error. Allow 30 minutes.
  experimental: { proxyTimeout: 30 * 60 * 1000 },
  async rewrites() {
    const backend = (process.env.KHMERDUB_API_ORIGIN || "http://127.0.0.1:8000").replace(/\/$/, "");
    return [{ source: "/backend-proxy/:path*", destination: `${backend}/:path*` }];
  },
};

export default nextConfig;
