import { ref, onMounted, onUnmounted, watch } from "vue";

// Tracks which of a set of section ids is currently nearest the top of the
// viewport — same IntersectionObserver approach useScrollReveal.js already
// uses for one-shot fade-ins, extended here for a continuously-updated
// "currently active nav item" instead. sectionIds is a Ref so the caller
// (ChapterToc.vue) can pass a different section list per chapter instance
// and have the observer re-attach automatically.
export function useScrollSpy(sectionIds) {
  const activeId = ref(null);
  let observer = null;

  function observe() {
    if (observer) observer.disconnect();
    const elements = sectionIds.value.map((id) => document.getElementById(id)).filter(Boolean);
    if (!elements.length) return;
    observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length) activeId.value = visible[0].target.id;
      },
      { rootMargin: "-80px 0px -70% 0px", threshold: 0 }
    );
    elements.forEach((el) => observer.observe(el));
  }

  onMounted(observe);
  watch(sectionIds, observe);
  onUnmounted(() => observer?.disconnect());

  return { activeId };
}
