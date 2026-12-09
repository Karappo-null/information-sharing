import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";

export default function HomeSection({ title, href, tone, children }: {
  title: string; href: string; tone: "important" | "popular" | "recent"; children: ReactNode;
}) {
  return <section className="sb-home-section" data-tone={tone}>
    <div className="sb-section-heading"><h2>{title}</h2><Link href={href} className="sb-text-link">もっと見る<ArrowRight aria-hidden="true" size={16} /></Link></div>
    {children}
  </section>;
}
