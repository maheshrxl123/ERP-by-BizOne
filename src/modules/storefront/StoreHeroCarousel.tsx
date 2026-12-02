import {
  IconArrowRight,
  IconChevronLeft,
  IconChevronRight,
  IconPlayerPause,
  IconPlayerPlay,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveSafeStorePath } from '../../core/storeCatalog';
import type { StoreBannerRecord } from '../../types/decorbiz';
import { StoreImage } from './StoreImage';
import { STORE_HERO_DEFAULT_IMAGE } from './storeTypes';

interface StoreHeroCarouselProps {
  banners: StoreBannerRecord[];
  heroAutoplay?: boolean;
  heroIntervalMs?: number;
  heroEyebrow?: string;
  onNavigate: (path: string) => void;
}

interface HeroSlide {
  id: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  ctaLink: string;
  imageUrl: string;
}

export function StoreHeroCarousel({
  banners,
  heroAutoplay = true,
  heroIntervalMs = 5000,
  heroEyebrow = 'Showroom Direct · Live Inventory',
  onNavigate,
}: StoreHeroCarouselProps) {
  const activeSlides: HeroSlide[] = (() => {
    const filtered = (banners || [])
      .filter((b) => b.is_active !== false)
      .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));

    if (filtered.length === 0) {
      return [
        {
          id: 'default-hero',
          title: 'Architectural Surfaces & Sculpted Bathware',
          subtitle:
            'Order vitrified floor slabs by box or exact sq.ft coverage, artisan basins, and solid brass faucets with own-fleet zone delivery or showroom pickup.',
          ctaLabel: 'Explore Collection',
          ctaLink: '/catalogue',
          imageUrl: STORE_HERO_DEFAULT_IMAGE,
        },
      ];
    }

    return filtered.map((b) => ({
      id: b.id,
      title: b.title || 'Architectural Surfaces & Sculpted Bathware',
      subtitle:
        b.subtitle ||
        'Curated tiles, sanitaryware, and solid brass fittings shipped directly from our showroom.',
      ctaLabel: b.cta_label || 'Explore Collection',
      ctaLink: resolveSafeStorePath(b.cta_link, '/catalogue'),
      imageUrl: b.image_file_id ? `/api/store/files/${b.image_file_id}` : STORE_HERO_DEFAULT_IMAGE,
    }));
  })();

  const slideCount = activeSlides.length;
  const [activeIndex, setActiveIndex] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const [hoverPaused, setHoverPaused] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (activeIndex >= slideCount) {
      setActiveIndex(0);
    }
  }, [activeIndex, slideCount]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setPrefersReducedMotion(Boolean(mq.matches));
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  const goPrev = useCallback(() => {
    setActiveIndex((prev) => (prev - 1 + slideCount) % slideCount);
  }, [slideCount]);

  const goNext = useCallback(() => {
    setActiveIndex((prev) => (prev + 1) % slideCount);
  }, [slideCount]);

  const isPlaying = slideCount > 1 && heroAutoplay && !userPaused && !hoverPaused && !prefersReducedMotion;
  const clampedInterval = Math.max(2500, Math.min(15000, Number(heroIntervalMs || 5000)));

  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slideCount);
    }, clampedInterval);
    return () => window.clearInterval(id);
  }, [isPlaying, clampedInterval, slideCount]);

  const currentSlide = activeSlides[activeIndex] || activeSlides[0];

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Showroom featured highlights"
      onMouseEnter={() => setHoverPaused(true)}
      onMouseLeave={() => setHoverPaused(false)}
      onFocusCapture={() => setHoverPaused(true)}
      onBlurCapture={() => setHoverPaused(false)}
      onKeyDown={(e) => {
        if (slideCount <= 1) return;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goPrev();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          goNext();
        }
      }}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (slideCount <= 1 || touchStartX.current === null) return;
        const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
        const delta = touchStartX.current - endX;
        touchStartX.current = null;
        if (Math.abs(delta) >= 45) {
          if (delta > 0) goNext();
          else goPrev();
        }
      }}
      className="relative bg-stone-900 overflow-hidden select-none"
    >
      {/* Background slides stack with smooth fade transition */}
      <div className="relative h-[400px] sm:h-[490px] w-full">
        {activeSlides.map((slide, idx) => {
          const visible = idx === activeIndex;
          return (
            <div
              key={slide.id}
              aria-hidden={!visible}
              className={`absolute inset-0 transition-opacity duration-500 ${
                visible ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
              }`}
            >
              <StoreImage
                src={slide.imageUrl}
                fallbackSrc={STORE_HERO_DEFAULT_IMAGE}
                alt={slide.title}
                width={1600}
                height={640}
                eager={idx === 0}
                skeletonClassName="bg-stone-800"
                className="w-full h-full object-cover opacity-75"
              />
            </div>
          );
        })}

        {/* Measured Contrast Scrim */}
        <div className="absolute inset-0 z-20 bg-gradient-to-r from-stone-950/85 via-stone-950/50 to-stone-950/20 flex items-center">
          <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8">
            <div className="max-w-xl space-y-4 text-white">
              <p className="text-xs uppercase tracking-[0.2em] text-stone-300 font-medium">
                {heroEyebrow || 'Showroom Direct · Live Inventory'}
              </p>
              <h1 className="text-3xl sm:text-5xl font-bold tracking-tight leading-tight [text-wrap:balance]">
                {currentSlide.title}
              </h1>
              <p className="text-sm sm:text-base text-stone-200 leading-relaxed">
                {currentSlide.subtitle}
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate(currentSlide.ctaLink)}
                  className="h-11 px-6 rounded-xl bg-white text-stone-900 text-sm font-semibold inline-flex items-center gap-2 hover:bg-stone-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>{currentSlide.ctaLabel}</span>
                  <IconArrowRight size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/orders')}
                  className="h-11 px-5 rounded-xl border border-white/40 text-white text-sm font-medium hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
                >
                  Track Your Order
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Multi-Banner Slider Controls */}
        {slideCount > 1 && (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous hero banner"
              className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-30 min-w-11 min-h-11 rounded-full bg-stone-950/60 hover:bg-stone-950/85 text-white border border-white/20 items-center justify-center backdrop-blur-xs transition-colors"
            >
              <IconChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next hero banner"
              className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-30 min-w-11 min-h-11 rounded-full bg-stone-950/60 hover:bg-stone-950/85 text-white border border-white/20 items-center justify-center backdrop-blur-xs transition-colors"
            >
              <IconChevronRight size={20} />
            </button>

            <div className="absolute bottom-4 left-4 right-4 z-30 max-w-7xl mx-auto flex items-center justify-between gap-3 pointer-events-none">
              <div className="flex items-center gap-1.5 pointer-events-auto" role="tablist" aria-label="Hero slides">
                {activeSlides.map((s, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-label={`Slide ${idx + 1}: ${s.title}`}
                      onClick={() => setActiveIndex(idx)}
                      className="min-w-9 min-h-9 flex items-center justify-center"
                    >
                      <span
                        className={`block h-2 rounded-full transition-all ${
                          selected ? 'w-7 bg-white' : 'w-2 bg-white/45 hover:bg-white/75'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 pointer-events-auto">
                <span className="text-[11px] font-medium text-stone-200 tabular-nums px-2">
                  {activeIndex + 1} / {slideCount}
                </span>
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label="Previous slide"
                  className="sm:hidden min-w-11 min-h-11 rounded-full bg-stone-950/65 text-white border border-white/20 flex items-center justify-center"
                >
                  <IconChevronLeft size={16} />
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  aria-label="Next slide"
                  className="sm:hidden min-w-11 min-h-11 rounded-full bg-stone-950/65 text-white border border-white/20 flex items-center justify-center"
                >
                  <IconChevronRight size={16} />
                </button>
                {heroAutoplay && (
                  <button
                    type="button"
                    onClick={() => setUserPaused((v) => !v)}
                    aria-label={userPaused ? 'Resume slide autoplay' : 'Pause slide autoplay'}
                    className="min-w-10 min-h-10 sm:min-w-9 sm:min-h-9 rounded-full bg-stone-950/65 hover:bg-stone-950/85 text-white border border-white/20 flex items-center justify-center backdrop-blur-xs"
                  >
                    {userPaused ? <IconPlayerPlay size={14} /> : <IconPlayerPause size={14} />}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
