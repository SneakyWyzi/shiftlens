import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";

export const metadata: Metadata = {
  title: "ShiftLens — расследование смены",
  description: "Рабочее пространство мастера смены для расследования недовыпуска и остановок ТПА.",
  icons: { icon: "/shiftlens.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
