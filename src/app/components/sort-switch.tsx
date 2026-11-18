import Link from "next/link";

export type SortOrder = "newest" | "popular";

export default function SortSwitch({ sort = "newest", path }: { sort?: SortOrder; path: string }) {
  return <nav aria-label="並び順" className="my-4 flex flex-wrap gap-2">
    {([{ value: "newest", label: "新着順" }, { value: "popular", label: "人気順" }] as const).map((option) => <Link
      key={option.value}
      href={option.value === "popular" ? `${path}?sort=popular` : path}
      aria-current={sort === option.value ? "page" : undefined}
      className={`rounded-full border px-4 py-2 text-sm ${sort === option.value ? "border-[#3460fb] bg-[#eef1ff] font-semibold text-[#3460fb]" : "border-[#cbd9d0] bg-white text-[#537064]"}`}
    >{option.label}</Link>)}
  </nav>;
}
