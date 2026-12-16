/** 16pxグリッドの単純な線アイコン。currentColor に従う */
const PATHS = {
  play: <path d="M4 2.5v11l9-5.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor" stroke="none" />,
  stepBack: <path d="M4 3v10M13 3.5v9L6.5 8z" fill="currentColor" />,
  step: <path d="M12 3v10M3 3.5v9L9.5 8z" fill="currentColor" />,
  prev: <path d="M8 3 3 8l5 5M13 3 8 8l5 5" />,
  next: <path d="m8 3 5 5-5 5M3 3l5 5-5 5" />,
  reset: <path d="M3 8a5 5 0 1 0 1.7-3.8M3 2v3.2h3.2" />,
  sound: <path d="M2.5 6v4H5l3.5 3V3L5 6zM11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6.3 6.3 0 0 1 0 9" />,
  mute: <path d="M2.5 6v4H5l3.5 3V3L5 6zM11 6l3.5 4M14.5 6 11 10" />,
  gear: <path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7M10.5 3v3M5.5 10v3" />,
  help: <path d="M5.6 6a2.4 2.4 0 1 1 3.6 2.1c-.8.5-1.2.9-1.2 1.9M8 12.4v.2" />,
  close: <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />,
  expand: <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />,
  split: <path d="M2.5 3h11v10h-11zM8 3v10" />,
  check: <path d="m3 8.5 3.2 3L13 4.5" />,
  chevron: <path d="m4 6 4 4 4-4" />,
} as const;

export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {PATHS[name]}
  </svg>
);
