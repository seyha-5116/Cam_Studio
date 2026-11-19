/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  images: { unoptimized: true },
  async rewrites() {
    const backend = (process.env.KHMERDUB_API_ORIGIN || "http://127.0.0.1:8000").replace(/\/$/, "");
    return [{ source: "/backend-proxy/:path*", destination: `${backend}/:path*` }];
  },
};

export default nextConfig;
