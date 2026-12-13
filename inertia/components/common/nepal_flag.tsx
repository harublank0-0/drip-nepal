/*
 * The national flag of Nepal, constructed as Schedule 1 of the Constitution
 * sets it out (crimson #DC143C, the blue border #003893, the white moon and
 * sun); with the border it is 1.219 times as high as it is wide. A thin white
 * edge keeps the border visible on a blue band. Decoration: hidden from screen
 * readers. Never stretch, crop or recolour it.
 */
export function NepalFlag({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="-5.90 -10.66 126.46 149.90"
      className={className}
    >
      <path
        fill="#FFFFFF"
        d="M-5.90 139.24 L114.25 139.24 L43.54 68.53 L120.55 68.53 L-5.90 -10.66 Z"
      />
      <path
        fill="#003893"
        d="M-4.30 137.64 L110.39 137.64 L39.68 66.93 L114.98 66.93 L-4.30 -7.77 Z"
      />
      <path
        fill="#DC143C"
        d="M0.00 133.33 L100.00 133.33 L29.29 62.62 L100.00 62.62 L0.00 0.00 Z"
      />
      <path
        fill="#FFFFFF"
        d="M5.08 39.14 A19.92 19.92 0 0 0 44.92 39.14 A21.40 21.40 0 0 1 5.08 39.14 Z M15.73 48.41 a9.27 9.27 0 1 0 18.54 0 a9.27 9.27 0 1 0 -18.54 0 Z  M34.27 48.41 L37.62 45.90 L33.56 44.86 Z M33.56 44.86 L35.70 41.26 L31.55 41.85 Z M31.55 41.85 L32.15 37.71 L28.55 39.84 Z M28.55 39.84 L27.51 35.78 L25.00 39.14 Z M25.00 39.14 L22.49 35.78 L21.45 39.84 Z M21.45 39.84 L17.85 37.71 L18.45 41.85 Z M18.45 41.85 L14.30 41.26 L16.44 44.86 Z M16.44 44.86 L12.38 45.90 L15.73 48.41 Z"
      />
      <path
        fill="#FFFFFF"
        d="M11.43 97.98 a13.57 13.57 0 1 0 27.14 0 a13.57 13.57 0 1 0 -27.14 0 Z M28.51 84.87 L25.00 76.58 L21.49 84.87 Z M21.49 84.87 L14.30 79.44 L15.40 88.38 Z M15.40 88.38 L6.47 87.28 L11.89 94.47 Z M11.89 94.47 L3.60 97.98 L11.89 101.49 Z M11.89 101.49 L6.47 108.68 L15.40 107.58 Z M15.40 107.58 L14.30 116.51 L21.49 111.09 Z M21.49 111.09 L25.00 119.38 L28.51 111.09 Z M28.51 111.09 L35.70 116.51 L34.60 107.58 Z M34.60 107.58 L43.53 108.68 L38.11 101.49 Z M38.11 101.49 L46.40 97.98 L38.11 94.47 Z M38.11 94.47 L43.53 87.28 L34.60 88.38 Z M34.60 88.38 L35.70 79.44 L28.51 84.87 Z"
      />
    </svg>
  )
}
