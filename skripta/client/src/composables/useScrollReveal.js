// A local Vue custom directive (`v-reveal`) — fades/slides an element up
// once it scrolls into view, then stops observing it (a one-shot reveal,
// not a repeating scroll-jank animation). Pure CSS transition driven by a
// class toggle, no animation library needed. `binding.value` is an
// optional delay in ms, for staggering a row of cards.
export const vReveal = {
  mounted(el, binding) {
    el.classList.add("reveal-init");
    const delay = binding.value ?? 0;
    if (delay) el.style.transitionDelay = `${delay}ms`;

    if (typeof IntersectionObserver === "undefined") {
      // SSR / prerender has no IntersectionObserver — show content
      // immediately rather than leaving it permanently hidden.
      el.classList.add("reveal-visible");
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            el.classList.add("reveal-visible");
            observer.unobserve(el);
          }
        }
      },
      { threshold: 0.15, rootMargin: "0px 0px -40px 0px" }
    );
    observer.observe(el);
  },
};
