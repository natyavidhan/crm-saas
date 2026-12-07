import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pdfkit", "bullmq", "ioredis", "nodemailer", "pg"],
};

export default nextConfig;
