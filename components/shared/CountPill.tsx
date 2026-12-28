import { designTokens } from "@/lib/design-tokens";

/** Small number beside a heading or button. Needs dtScreenVars() on a parent. */
export default function CountPill({ count }: { count: number }) {
  return (
    <span
      className="dt-pill"
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 24,
        height: 24,
        padding: "0 8px",
        borderRadius: 999,
        fontSize: designTokens.type.caption.size,
        fontWeight: designTokens.type.caption.weight,
      }}
    >
      {count}
    </span>
  );
}
