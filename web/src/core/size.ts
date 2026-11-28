const KIB = 1024, MIB = KIB * 1024, GIB = MIB * 1024;

/** A byte count as a person reads it. */
export const sizeText = (n: number): string => n < KIB ? `${n} B`
  : n < MIB ? `${(n / KIB).toFixed(1)} KB`
    : n < GIB ? `${(n / MIB).toFixed(1)} MB`
      : `${(n / GIB).toFixed(1)} GB`;
