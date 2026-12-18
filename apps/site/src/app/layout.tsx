import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

const siteUrl = "https://openmail.rodger.top/";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "OpenMail · 开源无广告的桌面邮件客户端",
  description:
    "OpenMail 完全开源、免费、无广告，支持 macOS 和 Windows。接入自己的 AI API 整理来信，预览用自然语言定制的插件式邮件汇总板块。",
  alternates: { canonical: "/" },
  openGraph: {
    title: "OpenMail · 开源无广告的桌面邮件客户端",
    description:
      "接入自己的 AI API 整理邮件。支持 macOS 和 Windows。内置插件式智能板块，看看如何用一句话定制邮件汇总。",
    type: "website",
    url: siteUrl,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body>
        {children}
      </body>
    </html>
  );
}
