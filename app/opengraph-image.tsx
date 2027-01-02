import { ImageResponse } from "next/og";

export const alt = "ClarityCode: See what changed. Fix one issue at a time.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The picture people see when they share a link to the site. */
export default function Image() {
    return new ImageResponse(
        <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "#f9fafb", color: "#111827" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 20, fontSize: 40 }}>
                <div style={{ width: 56, height: 56, borderRadius: 14, background: "#047857" }} />ClarityCode
            </div>
            <div style={{ display: "flex", flexDirection: "column", fontSize: 76, lineHeight: 1.15 }}><span>See what changed.</span><span>Fix one issue at a time.</span></div>
            <div style={{ display: "flex", flexDirection: "column", fontSize: 30, borderRadius: 14, overflow: "hidden" }}>
                <div style={{ display: "flex", padding: "14px 24px", background: "#fee2e2", color: "#991b1b" }}>- return orders[orders.length];</div>
                <div style={{ display: "flex", padding: "14px 24px", background: "#d1fae5", color: "#065f46" }}>+ return orders[orders.length - 1];</div>
            </div>
        </div>, size,
    );
}
