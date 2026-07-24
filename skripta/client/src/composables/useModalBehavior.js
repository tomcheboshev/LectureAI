import { watch, onUnmounted, ref, nextTick } from "vue";

// Elements a keyboard user can land on while tabbing through a modal's
// content — deliberately excludes anything already `disabled` (e.g. Modal.vue's
// buttons while `loading` is true) since a disabled control is skipped by
// real Tab navigation anyway.
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Shared modal ergonomics: Escape-to-close, body-scroll-lock, focus
// trapping, and focus restoration — previously every modal in the app
// (Modal.vue, UpgradeModal.vue, CancelSubscriptionModal.vue) let Tab carry
// a keyboard user straight out of the open modal into background page
// content while the overlay was still visually blocking it, which is both
// disorienting for sighted keyboard users and a real screen-reader trap.
//
// Callers must bind the returned `modalRef` to the modal's outer content
// panel (the element with `role="dialog"`) via `ref="modalRef"` — focus
// trapping and the initial autofocus both operate within that element's
// subtree.
export function useModalBehavior(isOpenRef, onClose) {
  const modalRef = ref(null);
  let previousOverflow = "";
  let previouslyFocusedEl = null;

  function focusableElements() {
    if (!modalRef.value) return [];
    // offsetParent is null for display:none elements — filters out
    // focusable-but-hidden content (e.g. a collapsed disclosure section).
    return Array.from(modalRef.value.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => el.offsetParent !== null);
  }

  function handleKeydown(e) {
    if (e.key === "Escape") {
      onClose();
      return;
    }
    if (e.key !== "Tab" || !modalRef.value) return;

    const focusable = focusableElements();
    if (focusable.length === 0) {
      // Nothing focusable inside (e.g. every control disabled while
      // submitting) — keep focus pinned on the modal panel itself rather
      // than letting Tab escape to the page behind it.
      e.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const focusIsInside = modalRef.value.contains(document.activeElement);

    if (e.shiftKey) {
      if (!focusIsInside || document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!focusIsInside || document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  watch(
    isOpenRef,
    (isOpen) => {
      if (isOpen) {
        previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        document.addEventListener("keydown", handleKeydown);
        previouslyFocusedEl = document.activeElement;
        // Deferred to nextTick (not requestAnimationFrame — rAF never
        // fires in a backgrounded/non-painting tab, e.g. under automated
        // testing) so the modal's v-if content has actually mounted into
        // modalRef by the time we look for something to focus.
        nextTick(() => {
          const [firstFocusable] = focusableElements();
          (firstFocusable ?? modalRef.value)?.focus();
        });
      } else {
        document.body.style.overflow = previousOverflow;
        document.removeEventListener("keydown", handleKeydown);
        // Return focus to whatever triggered the modal (e.g. the "Cancel
        // subscription" button) rather than leaving it lost on <body>.
        previouslyFocusedEl?.focus?.();
        previouslyFocusedEl = null;
      }
    },
    { immediate: true }
  );

  onUnmounted(() => {
    document.body.style.overflow = previousOverflow;
    document.removeEventListener("keydown", handleKeydown);
  });

  return { modalRef };
}
