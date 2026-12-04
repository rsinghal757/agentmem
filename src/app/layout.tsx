import type { Metadata, Viewport } from "next";
import { Inter, Source_Code_Pro, Source_Serif_4 } from "next/font/google";
import { ThemeScript } from "@/components/workspace/ThemeScript";
import { ClerkRootProvider } from "@/components/workspace/ClerkRootProvider";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const sourceSerif = Source_Serif_4({
  variable: "--font-source-serif",
  subsets: ["latin"],
  display: "swap",
});

const sourceCode = Source_Code_Pro({
  variable: "--font-source-code",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "GizzNote — A markdown desk for thinkers",
  applicationName: "GizzNote",
  description:
    "GizzNote is a markdown notebook where the note stays the centre of the screen and an agent works in the margin.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
    shortcut: ["/favicon.ico"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full overflow-hidden" suppressHydrationWarning>
      <head>
        <ThemeScript />
      </head>
      <body
        className={`${inter.variable} ${sourceSerif.variable} ${sourceCode.variable} h-full overflow-hidden bg-background text-foreground`}
      >
        <ClerkRootProvider>
          <div className="h-full w-full overflow-hidden">{children}</div>
        </ClerkRootProvider>
      </body>
    </html>
  );
}
