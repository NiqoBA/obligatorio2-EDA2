import { redirect } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  BrainCircuit,
  Check,
  MessageCircleMore,
  Play,
  ShieldCheck,
  Sparkles,
  Target,
  Users,
} from "lucide-react";
import { getCurrentActor } from "@/lib/auth/current";
import { homeFor } from "@/lib/navigation";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "V.Academy · Capacitación comercial con IA",
  description:
    "Transformá conocimiento aprobado en conversaciones comerciales más precisas con capacitación adaptativa, Coach IA y roleplays.",
  icons: { icon: "/brand/vacademy.svg" },
};

const benefits = [
  {
    icon: BookOpenCheck,
    title: "Conocimiento confiable",
    text: "Convertí documentación aprobada en fichas claras, trazables y siempre disponibles.",
  },
  {
    icon: Target,
    title: "Planes personalizados",
    text: "Cada representante avanza según sus brechas, objetivos y nivel de dominio.",
  },
  {
    icon: MessageCircleMore,
    title: "Coach IA contextual",
    text: "Respuestas y práctica basadas únicamente en el conocimiento autorizado.",
  },
  {
    icon: BrainCircuit,
    title: "Roleplays realistas",
    text: "Entrená objeciones, argumentos y cierre antes de la próxima conversación.",
  },
  {
    icon: BarChart3,
    title: "Progreso demostrable",
    text: "Medí estudio, práctica y dominio con una vista clara para cada gerente.",
  },
  {
    icon: ShieldCheck,
    title: "Control y cumplimiento",
    text: "Separá contenido de producto, operativo y comercial con permisos por rol.",
  },
];

export default async function LoginPage() {
  const actor = await getCurrentActor();
  if (actor) redirect(homeFor(actor));

  return (
    <main className="min-h-screen overflow-hidden bg-[#fffdfd] text-[#1E1B2E]">
      <section className="relative isolate overflow-hidden bg-[linear-gradient(180deg,#fff_0%,#fff9fc_35%,#FAC7E1_100%)]">
        <div className="absolute inset-0 -z-10 opacity-70 [background:radial-gradient(circle_at_12%_80%,#fff_0,transparent_25%),radial-gradient(circle_at_80%_64%,#fff_0,transparent_28%)]" />
        <nav className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8 lg:px-10">
          <Link href="/login" className="flex items-center gap-2.5" aria-label="V.Academy">
            <span className="grid size-8 rotate-3 place-items-center rounded-[10px] bg-[#A5467C] text-sm font-bold text-white shadow-[0_7px_18px_rgba(165,70,124,.24)]">
              V
            </span>
            <span className="font-display text-lg font-semibold tracking-[-0.04em]">
              V.Academy
            </span>
          </Link>
          <div className="hidden items-center gap-7 text-sm font-medium text-[#4b4760] md:flex">
            <a className="transition hover:text-[#A5467C]" href="#producto">
              Producto
            </a>
            <a className="transition hover:text-[#A5467C]" href="#beneficios">
              Beneficios
            </a>
            <a className="transition hover:text-[#A5467C]" href="#como-funciona">
              Cómo funciona
            </a>
          </div>
          <a
            href="#acceso"
            className="inline-flex h-10 items-center justify-center rounded-full bg-[#A5467C] px-5 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(165,70,124,.25)] transition hover:-translate-y-0.5 hover:bg-[#913767]"
          >
            Ingresar
          </a>
        </nav>

        <div className="mx-auto max-w-7xl px-5 pt-14 text-center sm:px-8 sm:pt-20 lg:px-10">
          <div className="mx-auto inline-flex items-center gap-2 rounded-full border border-[#A5467C]/15 bg-white/70 px-3.5 py-2 text-xs font-semibold text-[#6b3155] shadow-sm backdrop-blur">
            <span className="flex text-[#A5467C]" aria-hidden>
              ★★★★★
            </span>
            Capacitación comercial diseñada para equipos de alto desempeño
          </div>
          <h1 className="font-display mx-auto mt-6 max-w-4xl text-4xl leading-[1.05] font-semibold tracking-[-0.055em] sm:text-6xl lg:text-[4.5rem]">
            Conocimiento que se convierte en{" "}
            <span className="text-[#A5467C]">mejores conversaciones</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-base leading-7 text-[#5c576e] sm:text-lg">
            V.Academy transforma contenido aprobado en capacitación adaptativa,
            práctica con IA y progreso medible para todo tu equipo comercial.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <a
              href="#acceso"
              className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-[#A5467C] px-6 text-sm font-semibold text-white shadow-[0_12px_30px_rgba(165,70,124,.28)] transition hover:-translate-y-0.5 hover:bg-[#913767]"
            >
              Empezar ahora <ArrowRight className="size-4" />
            </a>
            <a
              href="#producto"
              className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-[#d8a9c4] bg-white/70 px-6 text-sm font-semibold text-[#65304f] transition hover:bg-white"
            >
              <Play className="size-4 fill-current" /> Ver cómo funciona
            </a>
          </div>

          <div className="relative mx-auto mt-14 max-w-5xl px-1 sm:mt-20 sm:px-8">
            <div className="absolute -inset-5 -z-10 rounded-[40px] bg-white/45 blur-xl" />
            <ProductPreview />
          </div>
        </div>
      </section>

      <section className="border-b border-[#eee9ef] bg-white py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-10 gap-y-4 px-5 text-xs font-semibold tracking-[0.08em] text-[#7b7687] uppercase sm:justify-between">
          <span>Conocimiento aprobado</span>
          <span>Aprendizaje adaptativo</span>
          <span>Coach con IA</span>
          <span>Roleplays</span>
          <span>Analítica de equipo</span>
        </div>
      </section>

      <section id="producto" className="scroll-mt-8 bg-white py-20 sm:py-28">
        <div className="mx-auto grid max-w-7xl items-center gap-14 px-5 sm:px-8 lg:grid-cols-2 lg:px-10">
          <div className="max-w-xl">
            <p className="flex items-center gap-2 text-xs font-bold tracking-[0.12em] text-[#A5467C] uppercase">
              <Sparkles className="size-4" /> Acerca de V.Academy
            </p>
            <h2 className="font-display mt-4 text-3xl leading-tight font-semibold tracking-[-0.045em] sm:text-5xl">
              Entrenamiento preciso para cada representante y cada producto.
            </h2>
            <p className="mt-6 text-base leading-7 text-[#625d70]">
              Centralizá el conocimiento, detectá brechas y convertí cada
              objetivo en una experiencia concreta de estudio, práctica y
              evaluación.
            </p>
            <ul className="mt-7 space-y-3 text-sm font-medium text-[#3e394d]">
              {[
                "Contenido trazable y controlado por mercado",
                "Recorridos personalizados según el nivel real",
                "Práctica segura antes de conversar con clientes",
              ].map((item) => (
                <li key={item} className="flex items-center gap-3">
                  <span className="grid size-6 place-items-center rounded-full bg-[#FAC7E1]/55 text-[#A5467C]">
                    <Check className="size-3.5 stroke-[3]" />
                  </span>
                  {item}
                </li>
              ))}
            </ul>
            <a
              href="#beneficios"
              className="mt-8 inline-flex items-center gap-2 text-sm font-bold text-[#004AFD] transition hover:gap-3"
            >
              Explorar capacidades <ArrowRight className="size-4" />
            </a>
          </div>
          <RoleplayPreview />
        </div>
      </section>

      <section
        id="beneficios"
        className="scroll-mt-8 px-5 pb-20 sm:px-8 sm:pb-28 lg:px-10"
      >
        <div className="relative mx-auto max-w-7xl overflow-hidden rounded-[32px] border border-[#efd9e6] bg-[linear-gradient(160deg,#fff_4%,#fff8fc_46%,#FAC7E1_160%)] px-5 py-14 sm:px-10 sm:py-20">
          <div className="absolute top-0 left-1/2 h-32 w-3/4 -translate-x-1/2 rounded-full bg-[#FAC7E1]/35 blur-3xl" />
          <div className="relative text-center">
            <p className="text-xs font-bold tracking-[0.12em] text-[#A5467C] uppercase">
              Todo el ciclo de aprendizaje
            </p>
            <h2 className="font-display mx-auto mt-4 max-w-2xl text-3xl leading-tight font-semibold tracking-[-0.045em] sm:text-5xl">
              De documentación dispersa a desempeño demostrable
            </h2>
            <p className="mx-auto mt-5 max-w-2xl text-sm leading-6 text-[#686274] sm:text-base">
              Una sola plataforma para crear, entrenar, practicar y medir.
            </p>
          </div>
          <div className="relative mt-10 grid gap-px overflow-hidden rounded-2xl border border-[#eadfe7] bg-[#eadfe7] sm:grid-cols-2 lg:grid-cols-3">
            {benefits.map(({ icon: Icon, title, text }) => (
              <article key={title} className="bg-white/90 p-6 sm:p-7">
                <span className="grid size-9 place-items-center rounded-xl bg-[#FAC7E1]/45 text-[#A5467C]">
                  <Icon className="size-4.5" />
                </span>
                <h3 className="mt-5 text-base font-bold">{title}</h3>
                <p className="mt-2 text-sm leading-6 text-[#706a7c]">{text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="como-funciona" className="scroll-mt-8 bg-[#1E1B2E] px-5 py-20 text-white sm:px-8 sm:py-28 lg:px-10">
        <div className="mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-[1fr_0.8fr]">
          <div>
            <p className="text-xs font-bold tracking-[0.12em] text-[#FAC7E1] uppercase">
              Simple para el equipo. Potente para el gerente.
            </p>
            <h2 className="font-display mt-4 max-w-2xl text-3xl leading-tight font-semibold tracking-[-0.045em] sm:text-5xl">
              Una mejora continua en cuatro pasos.
            </h2>
          </div>
          <div className="grid gap-3">
            {[
              ["01", "Centralizá", "Cargá y aprobá el conocimiento clave."],
              ["02", "Diagnosticá", "Detectá brechas reales por persona."],
              ["03", "Entrená", "Combiná estudio, Coach IA y roleplays."],
              ["04", "Mejorá", "Seguí el dominio y ajustá el programa."],
            ].map(([number, title, text]) => (
              <div key={number} className="flex gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-4">
                <span className="font-display text-sm font-semibold text-[#FAC7E1]">
                  {number}
                </span>
                <div>
                  <h3 className="font-semibold">{title}</h3>
                  <p className="mt-1 text-sm text-white/60">{text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="acceso" className="scroll-mt-8 bg-[#FAC7E1]/35 px-5 py-20 sm:px-8 sm:py-28">
        <div className="mx-auto grid max-w-5xl overflow-hidden rounded-[30px] bg-white shadow-[0_30px_80px_rgba(86,37,66,.14)] lg:grid-cols-[1.05fr_.95fr]">
          <div className="relative overflow-hidden bg-[#A5467C] p-8 text-white sm:p-12">
            <div className="absolute -right-20 -bottom-20 size-64 rounded-full border-[45px] border-white/10" />
            <p className="text-xs font-bold tracking-[0.12em] text-[#FAC7E1] uppercase">
              Tu equipo puede empezar hoy
            </p>
            <h2 className="font-display mt-4 text-3xl leading-tight font-semibold tracking-[-0.04em]">
              Convertí cada aprendizaje en una conversación mejor.
            </h2>
            <p className="mt-5 max-w-md text-sm leading-6 text-white/75">
              Accedé a tu espacio de V.Academy para continuar tu capacitación,
              practicar y revisar tu progreso.
            </p>
            <div className="mt-8 flex items-center gap-3 text-sm font-semibold">
              <span className="grid size-9 place-items-center rounded-full bg-white/15">
                <Users className="size-4" />
              </span>
              Un mismo lugar para representantes y gerentes
            </div>
          </div>
          <div className="p-8 sm:p-12">
            <div className="mb-7">
              <p className="text-xs font-bold tracking-[0.1em] text-[#A5467C] uppercase">
                Acceso seguro
              </p>
              <h2 className="font-display mt-2 text-2xl font-semibold">
                Iniciar sesión
              </h2>
              <p className="mt-2 text-sm text-[#706a7c]">
                Solo para usuarios autorizados.
              </p>
            </div>
            <LoginForm />
          </div>
        </div>
      </section>

      <footer className="bg-[#1E1B2E] px-5 py-7 text-white/55">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 text-xs sm:flex-row">
          <span className="font-display text-sm font-semibold text-white">V.Academy</span>
          <span>Capacitación comercial con inteligencia artificial</span>
        </div>
      </footer>
    </main>
  );
}

function ProductPreview() {
  return (
    <div className="overflow-hidden rounded-t-[24px] border border-white/80 bg-white p-2 shadow-[0_28px_80px_rgba(111,47,84,.22)] sm:rounded-t-[30px] sm:p-3">
      <div className="grid min-h-[260px] grid-cols-[54px_1fr] overflow-hidden rounded-t-[18px] border border-[#eeeaf0] bg-[#f8f7fa] text-left sm:min-h-[390px] sm:grid-cols-[180px_1fr]">
        <aside className="bg-[#1E1B2E] p-3 text-white sm:p-5">
          <div className="flex items-center gap-2 font-display text-xs font-semibold sm:text-base">
            <span className="grid size-6 place-items-center rounded-lg bg-[#A5467C] text-[10px]">V</span>
            <span className="hidden sm:inline">V.Academy</span>
          </div>
          <div className="mt-8 space-y-2">
            {["Inicio", "Capacitación", "Coach IA", "Roleplays", "Progreso"].map((item, index) => (
              <div
                key={item}
                className={`h-8 rounded-lg sm:flex sm:items-center sm:px-3 sm:text-[11px] ${
                  index === 0 ? "bg-white/12 text-white" : "text-white/45"
                }`}
              >
                <span className="hidden sm:inline">{item}</span>
              </div>
            ))}
          </div>
        </aside>
        <div className="p-4 sm:p-7">
          <div className="flex items-start justify-between">
            <div>
              <p className="text-[9px] font-semibold text-[#A5467C] sm:text-xs">
                Tu capacitación actual
              </p>
              <h3 className="font-display mt-1 text-base font-semibold sm:text-2xl">
                Hola, Sofía 👋
              </h3>
            </div>
            <span className="rounded-full bg-[#004AFD] px-3 py-1.5 text-[8px] font-semibold text-white sm:px-4 sm:text-[10px]">
              Continuar
            </span>
          </div>
          <div className="mt-5 grid gap-3 sm:mt-7 sm:grid-cols-[1.5fr_1fr]">
            <div className="relative overflow-hidden rounded-xl bg-[#1E1B2E] p-4 text-white sm:rounded-2xl sm:p-6">
              <div className="absolute -right-5 -bottom-10 size-28 rounded-full bg-[#A5467C]/50 blur-2xl" />
              <p className="text-[8px] font-bold tracking-wider text-[#FAC7E1] uppercase sm:text-[10px]">
                Objetivo actual
              </p>
              <p className="mt-2 max-w-[240px] text-xs font-semibold sm:text-lg">
                Manejo de objeciones y próximos pasos
              </p>
              <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className="h-full w-[68%] rounded-full bg-[#FAC7E1]" />
              </div>
              <p className="mt-2 text-[8px] text-white/50 sm:text-[10px]">68% completado</p>
            </div>
            <div className="rounded-xl border border-[#e9e5ec] bg-white p-4 sm:rounded-2xl sm:p-5">
              <p className="text-[8px] font-semibold text-[#777183] sm:text-[10px]">DOMINIO</p>
              <p className="font-display mt-2 text-2xl font-semibold sm:text-4xl">82%</p>
              <p className="mt-2 text-[8px] text-[#777183] sm:text-[10px]">+12% este mes</p>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 sm:mt-4 sm:gap-3">
            {[
              ["12", "Fichas"],
              ["7", "Prácticas"],
              ["4", "Objetivos"],
            ].map(([value, label]) => (
              <div key={label} className="rounded-xl border border-[#e9e5ec] bg-white p-3 sm:p-4">
                <p className="font-display text-sm font-semibold sm:text-xl">{value}</p>
                <p className="mt-1 text-[7px] text-[#777183] sm:text-[9px]">{label}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function RoleplayPreview() {
  return (
    <div className="relative mx-auto w-full max-w-xl">
      <div className="absolute -top-8 -left-8 size-40 rounded-full bg-[#FAC7E1]/50 blur-3xl" />
      <div className="relative overflow-hidden rounded-[28px] bg-[#f5edf2] p-4 shadow-[0_24px_70px_rgba(65,34,52,.12)] sm:p-6">
        <div className="rounded-[22px] bg-white p-5 sm:p-7">
          <div className="flex items-center justify-between border-b border-[#eee9ef] pb-5">
            <div className="flex items-center gap-3">
              <span className="grid size-10 place-items-center rounded-full bg-[#FAC7E1] font-display text-sm font-semibold text-[#6b3155]">
                LM
              </span>
              <div>
                <p className="text-sm font-bold">Roleplay con Dra. Méndez</p>
                <p className="text-xs text-[#777183]">Primera visita · Nivel intermedio</p>
              </div>
            </div>
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[#2f7d4f]">
              <span className="size-2 rounded-full bg-[#3bb36c]" /> En curso
            </span>
          </div>
          <div className="space-y-4 py-6">
            <div className="max-w-[82%] rounded-2xl rounded-tl-sm bg-[#f1eff5] p-4 text-sm leading-6 text-[#514b5d]">
              Tengo poco tiempo. ¿Qué valor agrega realmente esta solución?
            </div>
            <div className="ml-auto max-w-[86%] rounded-2xl rounded-tr-sm bg-[#FAC7E1]/70 p-4 text-sm leading-6 text-[#493044]">
              Antes de responder, ¿puedo preguntarle qué es lo que más le cuesta
              resolver hoy con sus clientes?
            </div>
          </div>
          <div className="flex items-center gap-3 rounded-2xl border border-[#e9e5ec] p-3">
            <div className="flex flex-1 items-end justify-center gap-1">
              {[8, 15, 10, 22, 14, 27, 17, 11, 19, 8].map((height, index) => (
                <span
                  key={`${height}-${index}`}
                  className="w-1 rounded-full bg-[#A5467C]"
                  style={{ height }}
                />
              ))}
            </div>
            <span className="grid size-9 place-items-center rounded-full bg-[#004AFD] text-white">
              <ArrowRight className="size-4" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
