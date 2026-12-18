"use client";

import Image, { type StaticImageData } from "next/image";
import { useEffect, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Download, Mail, Maximize2, Plus, X, ZoomIn, ZoomOut } from "lucide-react";
import { launchContent, type Locale } from "@/content/launch-content";
import stamp from "@/assets/air-mail.webp";
import zhInbox from "@/assets/screens/zh-inbox.webp";
import zhAi from "@/assets/screens/zh-ai.webp";
import zhSettings from "@/assets/screens/zh-settings.webp";
import zhPreview from "@/assets/screens/zh-preview.webp";
import zhBoard from "@/assets/screens/zh-board.webp";
import zhCodes from "@/assets/screens/zh-codes.webp";
import enInbox from "@/assets/screens/en-inbox.webp";
import enAi from "@/assets/screens/en-ai.webp";
import enSettings from "@/assets/screens/en-settings.webp";
import enPreview from "@/assets/screens/en-preview.webp";
import enBoard from "@/assets/screens/en-board.webp";
import enCodes from "@/assets/screens/en-codes.webp";

const screens = {
  zh: { inbox: zhInbox, ai: zhAi, steps: [zhSettings, zhPreview, zhBoard, zhCodes] },
  en: { inbox: enInbox, ai: enAi, steps: [enSettings, enPreview, enBoard, enCodes] },
};
const repo = "https://github.com/Rodgervvv/OpenMail";
const releases = repo + "/releases/latest";
const latestReleaseApi = "https://api.github.com/repos/Rodgervvv/OpenMail/releases/latest";
const license = repo + "/blob/main/LICENSE";
const sections = ["source", "ai", "boards", "faq"];
const releaseTagPattern = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function releaseTagFrom(value: unknown) {
  if (typeof value !== "object" || value === null || !("tag_name" in value)) {
    return null;
  }
  return typeof value.tag_name === "string" && releaseTagPattern.test(value.tag_name)
    ? value.tag_name
    : null;
}

function AirMail() {
  return (
    <div className="airmail" aria-hidden="true">
      <div className="paper">
        <div className="stamp">
          <Image src={stamp} alt="" preload />
          <div><b>OPENMAIL</b><span>✦</span>AIR MAIL</div>
        </div>
      </div>
      <svg viewBox="0 0 260 112" className="postmark" fill="none" stroke="currentColor" strokeWidth="1.8">
        {[0, 11, 22, 33, 44].map((y) => (
          <path key={y} transform={`translate(0 ${y})`} d="M3 35q20 -11 40 0t40 0t40 0t37 0" />
        ))}
        <circle cx="206" cy="56" r="52" />
        <circle cx="206" cy="56" r="47" strokeWidth="1" />
        <path d="M163 43h86M163 68h86" />
        <g fill="currentColor" stroke="none" textAnchor="middle">
          <text x="206" y="33" fontSize="11" letterSpacing="2">AIR MAIL</text>
          <text x="206" y="61" fontSize="15" letterSpacing="1">OPENMAIL</text>
          <text x="206" y="86" fontSize="13" letterSpacing="3">✦ ✦ ✦</text>
        </g>
      </svg>
    </div>
  );
}

function Screenshot({ src, alt, locale, label, kind, step, releaseLabel }: {
  src: StaticImageData;
  alt: string;
  locale: Locale;
  label: string;
  kind: "inbox" | "ai" | "boards";
  step?: number;
  releaseLabel: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(false);
  const c = launchContent[locale];
  const caption = [releaseLabel, label, c.sample].join(" · ");

  return (
    <figure className={`capture ${kind}-capture`}>
      <button className="frame" onClick={() => dialog.current?.showModal()} aria-label={c.expand + " · " + caption}>
        <span className="crop" data-step={step}>
          <Image src={src} alt={alt} loading={kind === "inbox" ? "eager" : "lazy"} />
        </span>
        <span className="expand"><Maximize2 size={16} /></span>
      </button>
      <figcaption>
        <span>{caption}</span>
        <button onClick={() => dialog.current?.showModal()}>{c.expand}<ZoomIn size={14} /></button>
      </figcaption>
      <dialog ref={dialog} aria-label={caption} onClose={() => setZoom(false)}
        onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
        <div className="tools">
          <span>{caption}</span>
          <button onClick={() => setZoom(!zoom)} aria-label={zoom ? c.fit : c.zoom}>
            {zoom ? <ZoomOut size={21} /> : <ZoomIn size={21} />}
          </button>
          <button onClick={() => dialog.current?.close()} aria-label={c.close}><X size={21} /></button>
        </div>
        <div className={zoom ? "viewer zoom" : "viewer"} key={String(zoom)}>
          <Image src={src} alt={alt} onClick={() => setZoom(!zoom)} />
        </div>
      </dialog>
    </figure>
  );
}

export default function Home() {
  const [locale, setLocale] = useState<Locale>("zh");
  const [step, setStep] = useState(0);
  const [releaseVersion, setReleaseVersion] = useState<string | null>(null);
  const c = launchContent[locale];
  const shots = screens[locale];
  const current = c.steps[step];
  const releaseLabel = releaseVersion ?? c.latestLabel;

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);

    fetch(latestReleaseApi, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((release: unknown) => {
        const tag = releaseTagFrom(release);
        if (tag) {
          setReleaseVersion(tag);
        }
      })
      .catch(() => undefined)
      .finally(() => window.clearTimeout(timeout));

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const actions = (
    <div className="actions">
      <a href={releases} className="pill primary"><Download size={17} />{c.download}</a>
      <a href={repo} className="pill secondary"><GithubIcon className="size-[18px]" />{c.source}</a>
    </div>
  );

  return (
    <div id="top">
      <header>
        <a href="#top" className="brand"><LogoMark />OpenMail</a>
        <nav>
          {sections.map((id, i) => <a key={id} href={"#" + id}>{c.nav[i]}</a>)}
        </nav>
        <div className="utilities">
          <button onClick={() => setLocale(locale === "zh" ? "en" : "zh")}
            aria-label={locale === "zh" ? "Switch to English" : "切换到中文"}>
            {locale === "zh" ? "EN" : "中文"}
          </button>
          <a className="pill primary" href={releases}>{c.download}<ArrowUpRight size={15} /></a>
        </div>
      </header>

      <main>
        <section className="hero">
          <h1>OpenMail</h1>
          <AirMail />
          <p className="lead">{c.lead}</p>
          <p className="intro">{c.intro}</p>
          <div className="meta">
            <span>{releaseLabel}</span><i />macOS &amp; Windows<i /><a href={license}>MIT</a>
          </div>
          {actions}
          <a className="teaser" href="#boards"><span>{c.preview}</span>{c.teaser}<ArrowDownRight size={16} /></a>
        </section>

        <section id="source">
          <h2>{c.open}</h2>
          <p className="body-copy">{c.openBody}</p>
          <Screenshot src={shots.inbox} alt={c.inboxAlt} locale={locale} label={c.inbox} kind="inbox" releaseLabel={releaseLabel} />
        </section>

        <section id="ai" className="chapter">
          <div>
            <h2>{c.ai}</h2>
            <p className="body-copy">{c.aiBody}</p>
            <p className="body-copy">{c.setup}</p>
            <p className="note">{c.optional}</p>
          </div>
          <Screenshot src={shots.ai} alt={c.aiAlt} locale={locale} label={c.aiLabel} kind="ai" releaseLabel={releaseLabel} />
        </section>

        <section id="boards" className="chapter">
          <p className="status">{c.status(releaseLabel)}</p>
          <h2>{c.boards}</h2>
          <p className="body-copy">{c.boardsBody}</p>
          <div className="steps" role="group" aria-label={c.gallery}>
            {c.steps.map((item, i) => (
              <button key={i} aria-pressed={step === i} onClick={() => setStep(i)}>{item.label}</button>
            ))}
          </div>
          <div aria-live="polite">
            <p className="story">{current.text}</p>
            <Screenshot src={shots.steps[step]} alt={current.alt} locale={locale} label={current.label} kind="boards" step={step} releaseLabel={releaseLabel} />
          </div>
        </section>

        <section id="faq" className="chapter">
          <h2>{c.faq}</h2>
          <div>
            {c.questions.map(([q, a], i) => (
              <details key={i}>
                <summary>{q}<Plus size={19} /></summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="install" id="download">
          <h2>{c.install}</h2>
          <p>{c.packages}</p>
          {actions}
        </section>
      </main>
      <footer>
        <a href="#top" className="brand"><LogoMark small />OpenMail</a>
        <span>{c.origin}</span>
        <a href={license}>MIT</a>
        <a href={repo}>GitHub</a>
        <a href="https://resume.rodger.top/">Rodger <ArrowUpRight size={13} /></a>
      </footer>
    </div>
  );
}

function LogoMark({ small = false }: { small?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-[0.62rem] bg-[#1e5a91] text-white ${
        small ? "size-6" : "size-7"
      }`}
    >
      <Mail className={small ? "size-3" : "size-3.5"} />
    </span>
  );
}

function GithubIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" className={className}>
      <path d="M12 .8a11.2 11.2 0 0 0-3.54 21.83c.56.1.77-.24.77-.54v-2.1c-3.14.68-3.8-1.33-3.8-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 .1 1.57-1.65 3.13-1.17.1-.73.4-1.65.7-2.03-2.5-.29-5.14-1.25-5.14-5.57 0-1.23.44-2.24 1.16-3.03-.12-.29-.5-1.44.11-3 0 0 .95-.3 3.1 1.16a10.8 10.8 0 0 1 5.65 0c2.16-1.46 3.1-1.16 3.1-1.16.62 1.56.23 2.71.11 3 .73.79 1.16 1.8 1.16 3.03 0 4.33-2.64 5.28-5.16 5.56.41.35.77 1.05.77 2.12v3.14c0 .3.2.65.78.54A11.2 11.2 0 0 0 12 .8Z" />
    </svg>
  );
}
