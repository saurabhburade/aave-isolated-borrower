/** biome-ignore-all lint/performance/noImgElement: Small static icons are already sized and use original asset URLs. */
/* eslint-disable @next/next/no-img-element -- Small static icons use their original local or network asset URLs. */
export function ProtocolMark({ venue }: { venue: string }) {
  return (
    <span className="protocol-mark" title={venue}>
      <img src="/tokens/aave.png" alt="" width={28} height={28} />
    </span>
  );
}
