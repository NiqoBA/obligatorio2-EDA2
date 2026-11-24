import { CheckCircle2 } from "lucide-react";
import { cleanTitle, type Slide } from "@/modules/learning/presentation";
import { cn } from "@/lib/utils";

/** Palette of the study presentations. Text on pink stays dark for legibility. */
export const PINK = "#FAC7E1";
export const MAGENTA = "#A5467C";
export const BLUE = "#004AFD";
export const INK = "#1E1B2E";

/**
 * One slide, rendered for a 16:9 canvas. Sizes are relative to the slide width (container query
 * units), so the same markup is the large slide and its real thumbnail. When the slide is narrow
 * (phone), it reflows: natural height, fixed readable sizes, columns stacked.
 */
export function SlideCanvas({
  slide,
  studied,
  thumbnail = false,
}: {
  slide: Slide;
  studied?: boolean;
  thumbnail?: boolean;
}) {
  const pink = slide.kind === "section";
  return (
    <div
      className={cn("@container h-full w-full", thumbnail && "pointer-events-none select-none")}
      style={{ background: pink ? PINK : "#FFFFFF", color: INK }}
      aria-hidden={thumbnail || undefined}
    >
      <div data-fit className="flex h-full flex-col px-[calc(6cqw*var(--k,1))] py-[calc(4.5cqw*var(--k,1))] @max-2xl:px-5 @max-2xl:py-6">
        <Body slide={slide} studied={studied} />
      </div>
    </div>
  );
}

const eyebrowCls = "text-[calc(1.2cqw*var(--k,1))] font-semibold tracking-[0.08em] uppercase @max-2xl:text-[11px]";
const titleCls = "text-[calc(3cqw*var(--k,1))] leading-[1.15] font-semibold @max-2xl:text-[1.35rem]";
const bodyCls = "text-[calc(1.65cqw*var(--k,1))] leading-[1.55] @max-2xl:text-[1rem]";
const asideCls = "text-[calc(1.45cqw*var(--k,1))] leading-[1.5] @max-2xl:text-[0.95rem]";

function Body({ slide, studied }: { slide: Slide; studied?: boolean }) {
  if (slide.kind === "cover") {
    return (
      <div className="my-auto max-w-[80%] space-y-[calc(2.2cqw*var(--k,1))] @max-2xl:max-w-none @max-2xl:space-y-4">
        <p className={eyebrowCls} style={{ color: MAGENTA }}>
          {slide.eyebrow}
        </p>
        <h1 className="text-[calc(4.6cqw*var(--k,1))] leading-[1.08] font-semibold @max-2xl:text-[2rem]">{slide.title}</h1>
        {slide.description && <p className={cn(bodyCls, "text-[#4b4760]")}>{slide.description}</p>}
        <ol className="space-y-[calc(1.2cqw*var(--k,1))] border-t pt-[calc(2cqw*var(--k,1))] @max-2xl:space-y-3 @max-2xl:pt-4" style={{ borderColor: `${MAGENTA}55` }}>
          {slide.blocks.map((b) => (
            <li key={b.code} className="flex items-baseline gap-[calc(1.6cqw*var(--k,1))] @max-2xl:gap-3">
              <span className="text-[calc(2.4cqw*var(--k,1))] font-semibold tabular-nums @max-2xl:text-xl" style={{ color: MAGENTA }}>
                {b.number}
              </span>
              <span className={cn(bodyCls, "font-medium")}>{b.title}</span>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  if (slide.kind === "section") {
    return (
      <div className="my-auto space-y-[calc(2cqw*var(--k,1))] @max-2xl:space-y-4 @max-2xl:py-10">
        <span className="block text-[calc(9cqw*var(--k,1))] leading-none font-semibold tabular-nums @max-2xl:text-6xl">{slide.number}</span>
        <p className={eyebrowCls}>{slide.code}</p>
        <h2 className="max-w-[85%] text-[calc(4.4cqw*var(--k,1))] leading-[1.1] font-semibold @max-2xl:max-w-none @max-2xl:text-[1.9rem]">{slide.title}</h2>
      </div>
    );
  }

  if (slide.kind === "end") {
    return (
      <div className="my-auto max-w-[75%] space-y-[calc(2cqw*var(--k,1))] @max-2xl:max-w-none @max-2xl:space-y-4">
        <CheckCircle2 className="size-[calc(4cqw*var(--k,1))] @max-2xl:size-9" style={{ color: MAGENTA }} aria-hidden />
        <h2 className={titleCls}>{slide.title}</h2>
        <p className={cn(bodyCls, "text-[#4b4760]")}>
          Leer registra tu progreso de estudio. El dominio de cada objetivo se demuestra después, con práctica con el coach y evaluación.
        </p>
      </div>
    );
  }

  // Content slide (white).
  const hasAside = slide.aside.length > 0;
  const label =
    slide.layout === "intro"
      ? slide.continued
        ? "Explicación (continuación)"
        : "Qué es y por qué importa"
      : slide.layout === "detail"
        ? slide.paragraphs.length
          ? slide.continued
            ? "En profundidad (continuación)"
            : "En profundidad"
          : "Puntos clave y límites"
        : slide.continued
          ? "Fuentes (continuación)"
          : "Fuentes de esta ficha";
  return (
    <article className="flex min-h-0 flex-1 flex-col gap-[calc(1.8cqw*var(--k,1))] @max-2xl:gap-4">
      <header className="space-y-[calc(0.8cqw*var(--k,1))] @max-2xl:space-y-1.5">
        <p className={eyebrowCls} style={{ color: MAGENTA }}>
          {slide.blockNumber} · {label}
          {studied && <span className="ml-[calc(1cqw*var(--k,1))] normal-case tracking-normal text-[#2f7d4f]">· Estudiada</span>}
        </p>
        <h2 className={titleCls}>{slide.cardTitle}</h2>
        {slide.pendingReview && (
          <p className={cn(asideCls, "text-[#8a5a00]")}>Ficha pendiente de revisión: todavía no es material oficial.</p>
        )}
        {slide.internalUse && <p className={cn(asideCls, "text-[#4b4760]")}>Uso interno operativo: no es un mensaje autorizado para clientes.</p>}
        {slide.relatedObjectives && slide.relatedObjectives.length > 0 && (
          <p className={cn(asideCls, "text-[#4b4760]")}>
            Relacionada con:{" "}
            {slide.part === 1 ? slide.relatedObjectives.map((o) => `${o.code} · ${o.title}`).join("; ") : slide.relatedObjectives.map((o) => o.code).join(", ")}
          </p>
        )}
      </header>

      <div className={cn("grid min-h-0 flex-1 gap-[calc(3.5cqw*var(--k,1))] @max-2xl:grid-cols-1 @max-2xl:gap-5", hasAside && "grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]")}>
        <div className="min-w-0 space-y-[calc(1.4cqw*var(--k,1))] @max-2xl:space-y-3">
          {slide.lead && <p className="text-[calc(2.05cqw*var(--k,1))] leading-[1.4] font-semibold @max-2xl:text-[1.1rem]">{slide.lead}</p>}
          {slide.paragraphs.map((p) => (
            <p key={p} className={bodyCls}>
              {p}
            </p>
          ))}
          {slide.layout === "sources" &&
            (slide.evidence.length ? (
              <ul className="space-y-[calc(1.4cqw*var(--k,1))] @max-2xl:space-y-3">
                {slide.evidence.map((e) => (
                  <li key={e.id} className="border-l-[calc(0.25cqw*var(--k,1))] pl-[calc(1.6cqw*var(--k,1))] @max-2xl:border-l-2 @max-2xl:pl-3" style={{ borderColor: MAGENTA }}>
                    {e.quote && <p className={cn(asideCls, "italic")}>«{e.quote.replace(/\s+/g, " ").trim()}»</p>}
                    <p className={cn("text-[calc(1.2cqw*var(--k,1))] text-[#4b4760] @max-2xl:text-xs")}>{[cleanTitle(e.documentTitle), e.locator].filter(Boolean).join(" · ")}</p>
                  </li>
                ))}
              </ul>
            ) : (
              !slide.continued && <p className={cn(bodyCls, "text-[#4b4760]")}>Esta ficha no tiene citas registradas.</p>
            ))}
          {slide.meta.length > 0 && <p className="text-[calc(1.2cqw*var(--k,1))] text-[#4b4760] @max-2xl:text-xs">{slide.meta.join(" · ")}</p>}
        </div>
        {hasAside && (
          <aside className="min-w-0 space-y-[calc(1.6cqw*var(--k,1))] border-l-[calc(0.2cqw*var(--k,1))] pl-[calc(2.4cqw*var(--k,1))] @max-2xl:border-t @max-2xl:border-l-0 @max-2xl:pt-4 @max-2xl:pl-0" style={{ borderColor: `${MAGENTA}66` }}>
            {slide.aside.map((sec) => (
              <section key={sec.kind}>
                <h3 className={cn(eyebrowCls, "mb-[calc(0.8cqw*var(--k,1))] @max-2xl:mb-1.5")} style={{ color: MAGENTA }}>
                  {sec.title}
                </h3>
                <ul className={cn(asideCls, "space-y-[calc(0.7cqw*var(--k,1))] @max-2xl:space-y-1.5", sec.kind === "points" ? "list-decimal pl-[calc(2.2cqw*var(--k,1))] @max-2xl:pl-5" : "list-disc pl-[calc(2.2cqw*var(--k,1))] @max-2xl:pl-5")}>
                  {sec.items.map((it) => (
                    <li key={it}>{it}</li>
                  ))}
                </ul>
              </section>
            ))}
          </aside>
        )}
      </div>

    </article>
  );
}
