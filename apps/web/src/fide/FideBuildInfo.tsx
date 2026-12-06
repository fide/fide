import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
/** The Fide build shown as the app's version. APP_VERSION stays T3 Code's: version-skew checks compare it with servers. */
export const FIDE_CODE_BUILD = import.meta.env.VITE_FIDE_CODE_BUILD || "dev";

const T3CODE_BASE_COMMIT = import.meta.env.VITE_T3CODE_BASE_COMMIT;
const T3CODE_BASE_DATE = import.meta.env.VITE_T3CODE_BASE_DATE;

/** The version row's description. Opens to show which upstream T3 Code commit this build is over. */
export function FideVersionDescription({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        className="inline-flex items-center gap-1 text-left"
        onClick={() => setOpen((value) => !value)}
      >
        {text}
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 transition-transform", open && "rotate-180")}
        />
      </button>
      {open ? (
        <span className="mt-0.5 block">
          Over upstream T3 Code main
          {T3CODE_BASE_COMMIT ? (
            <>
              {" "}
              (
              <a
                className="underline"
                href={`https://github.com/pingdotgg/t3code/commit/${T3CODE_BASE_COMMIT}`}
                target="_blank"
                rel="noreferrer"
              >
                {T3CODE_BASE_COMMIT.slice(0, 7)}
              </a>
              {T3CODE_BASE_DATE ? `, ${T3CODE_BASE_DATE}` : null})
            </>
          ) : null}
        </span>
      ) : null}
    </>
  );
}
