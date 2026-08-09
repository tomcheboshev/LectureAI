<template>
  <div v-if="loading" class="max-w-[1920px] mx-auto px-4 sm:px-6 lg:px-10 py-8">
    <div class="skeleton h-8 w-1/2 rounded mb-3"></div>
    <div class="skeleton h-4 w-2/3 rounded mb-8"></div>
    <div class="skeleton h-64 w-full rounded-2xl"></div>
  </div>

  <div v-else-if="error" class="max-w-6xl mx-auto px-4 sm:px-6 py-8">
    <div class="rounded-2xl border border-danger/30 bg-danger/5 text-danger p-6">{{ error }}</div>
  </div>

  <!-- Generation still in progress (async background job) -->
  <div v-else-if="pkg && pkg.status === 'failed'" class="max-w-2xl mx-auto px-4 sm:px-6 py-16 text-center">
    <span class="inline-flex items-center justify-center w-14 h-14 rounded-full bg-danger/10 text-danger mb-5">
      <ExclamationTriangleIcon class="w-7 h-7" />
    </span>
    <h1 class="font-display font-bold text-xl text-slate-900 dark:text-white mb-2">{{ t("studyPackage.failed.title") }}</h1>
    <p class="text-sm text-slate-500 dark:text-slate-400 mb-6">{{ pkg.generationError || t("studyPackage.failed.defaultMessage") }}</p>
    <div class="flex items-center justify-center gap-3">
      <button
        :disabled="retrying || deleting"
        class="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed transition"
        @click="retry"
      >
        <ArrowPathIcon class="w-4 h-4" :class="retrying ? 'animate-spin' : ''" /> {{ t("studyPackage.failed.tryAgain") }}
      </button>
      <button
        :disabled="retrying || deleting"
        class="inline-flex items-center gap-2 rounded-xl border-2 border-danger/30 text-danger px-5 py-2.5 text-sm font-semibold hover:bg-danger/10 disabled:opacity-50 disabled:cursor-not-allowed transition"
        @click="confirmDelete = true"
      >
        <TrashIcon class="w-4 h-4" :class="deleting ? 'animate-spin' : ''" /> {{ t("common.delete") }}
      </button>
    </div>
  </div>

  <div v-else-if="pkg && (pkg.status !== 'completed' || celebrating)" class="max-w-[1920px] mx-auto px-4 sm:px-6 lg:px-10 py-8">
    <GenerationExperience :pkg="pkg" @finished="celebrating = false" />
  </div>

  <div v-else-if="pkg" class="max-w-[1920px] mx-auto px-4 sm:px-6 lg:px-10 py-8">
    <RouterLink to="/dashboard" class="inline-flex items-center gap-1 text-sm font-semibold text-slate-500 hover:text-primary transition mb-3">
      <ArrowLeftIcon class="w-4 h-4" /> {{ t("studyPackage.backToDashboard") }}
    </RouterLink>

    <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-4 mb-6">
      <div>
        <h1 class="font-display font-extrabold text-2xl sm:text-3xl text-slate-900 dark:text-white">{{ pkg.metadata.video_title }}</h1>
        <p class="text-slate-500 dark:text-slate-400 mt-1 mb-3">{{ pkg.metadata.short_description }}</p>
        <div class="flex flex-wrap gap-1.5">
          <span class="badge badge-primary">{{ pkg.metadata.subject }}</span>
          <span v-if="pkg.metadata.material_category" class="badge badge-secondary">{{ pkg.metadata.material_category }}</span>
          <span class="badge">{{ pkg.metadata.estimated_level }}</span>
          <span class="badge">{{ pkg.metadata.content_type }}</span>
          <span class="badge">{{ t("studyPackage.header.duration", { minutes: pkg.metadata.estimated_duration_minutes }) }}</span>
          <span class="badge">{{ t("studyPackage.header.transcriptQuality", { quality: pkg.metadata.transcript_quality }) }}</span>
          <span v-if="pkg.source?.type === 'youtube'" class="badge badge-danger">
            <VideoCameraIcon class="w-3 h-3 mr-1" /> {{ pkg.source.channel || "YouTube" }}
          </span>
          <span v-else-if="pkg.source?.type === 'pdf'" class="badge">
            <DocumentIcon class="w-3 h-3 mr-1" /> {{ pkg.source.filename || "PDF" }}
          </span>
          <span v-else-if="pkg.source?.type === 'docx'" class="badge">
            <DocumentIcon class="w-3 h-3 mr-1" /> {{ pkg.source.filename || "DOCX" }}
          </span>
          <span v-else-if="pkg.sources?.length" class="badge">
            <DocumentIcon class="w-3 h-3 mr-1" /> {{ t("studyPackage.header.sourceCount", { count: pkg.sources.length }) }}
          </span>
        </div>
        <p v-if="pkg.sources?.length > 1" class="text-xs text-slate-400 mt-2">
          {{ orderedSourceFilenames.join(" · ") }}
        </p>
      </div>
      <div class="shrink-0 flex items-center gap-2">
        <div class="relative" ref="exportMenuRef">
          <button class="inline-flex items-center gap-1.5 rounded-lg border-2 border-slate-200 dark:border-border-dark px-3.5 py-2 text-sm font-semibold hover:border-slate-400 transition" @click="exportOpen = !exportOpen">
            <ArrowDownTrayIcon class="w-4 h-4" /> {{ t("studyPackage.export.button") }}
          </button>
          <Transition name="fade">
            <div v-if="exportOpen" class="absolute right-0 top-11 z-20 w-52 rounded-xl border border-slate-200 dark:border-border-dark bg-white dark:bg-surface-dark shadow-lg py-1.5">
              <button class="w-full text-left px-3.5 py-2 text-sm hover:bg-slate-50 dark:hover:bg-white/5 transition" @click="doExport('md')">{{ t("studyPackage.export.markdown") }}</button>
              <button class="w-full text-left px-3.5 py-2 text-sm hover:bg-slate-50 dark:hover:bg-white/5 transition" @click="doExport('json')">{{ t("studyPackage.export.json") }}</button>
              <button class="w-full text-left px-3.5 py-2 text-sm hover:bg-slate-50 dark:hover:bg-white/5 transition" @click="doExport('print')">{{ t("studyPackage.export.print") }}</button>
              <p v-if="!auth.isPro" class="px-3.5 pt-1.5 text-[11px] text-slate-400 border-t border-slate-100 dark:border-border-dark mt-1">{{ t("studyPackage.export.watermarkNote") }}</p>
            </div>
          </Transition>
        </div>
        <button class="inline-flex items-center gap-1.5 rounded-lg border-2 border-danger/30 text-danger px-3.5 py-2 text-sm font-semibold hover:bg-danger/10 transition" @click="confirmDelete = true">
          <TrashIcon class="w-4 h-4" /> {{ t("common.delete") }}
        </button>
      </div>
    </div>

    <!-- A source can be left "pending" (not failed) if the AI provider was
         still unavailable after every retry — the package still completes
         and is fully usable with whatever succeeded; the automatic recovery
         sweep (server-side, see server/CLAUDE.md's reliability notes) keeps
         retrying pending sections in the background with no action needed
         here. This is shown plainly rather than silently, so a package with
         fewer chapters than uploaded files doesn't read as a silent bug. -->
    <div v-if="pendingSectionCount > 0" class="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 mb-6 text-sm text-slate-700 dark:text-slate-200">
      <ArrowPathIcon class="w-4 h-4 shrink-0 mt-0.5 text-warning animate-spin" />
      <p>{{ t("studyPackage.pendingSections", { count: pendingSectionCount }) }}</p>
    </div>

    <!-- The chapters (Summary tab) always come from a different, earlier
         step than the final teaching-synthesis call (Study Notes/Core
         Concepts tabs) — see server/CLAUDE.md's reliability notes. A
         synthesis failure (most commonly AI capacity) no longer discards
         those chapters or fails the package; this says so plainly rather
         than letting the Study Notes/Core Concepts tabs look emptily wrong,
         and clears itself once the background recovery sweep succeeds. -->
    <div v-if="pkg?.teachingSynthesisStatus === 'degraded'" class="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 mb-6 text-sm text-slate-700 dark:text-slate-200">
      <ArrowPathIcon class="w-4 h-4 shrink-0 mt-0.5 text-warning animate-spin" />
      <p>{{ t("studyPackage.teachingSynthesisDegraded") }}</p>
    </div>

    <div class="flex flex-col lg:flex-row gap-6">
      <!-- Tab nav -->
      <nav class="flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible lg:w-56 shrink-0 pb-1 lg:pb-0 lg:sticky lg:top-20 lg:self-start">
        <button
          v-for="tabItem in tabs"
          :key="tabItem.id"
          class="flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap transition"
          :class="tab === tabItem.id ? 'bg-primary/10 text-primary' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5'"
          @click="selectTab(tabItem.id)"
        >
          <component :is="tabItem.icon" class="w-4.5 h-4.5 shrink-0" />
          {{ t(tabItem.labelKey) }}
        </button>
      </nav>

      <!-- Tab content -->
      <!--
        Every pane below uses v-show (not v-if/v-else-if) so switching tabs
        never unmounts a pane's component tree — QuizPlayer/FlashcardDeck/
        TrueFalseQuiz/ConceptExplainer all keep their in-progress state
        (current question, learned cards, fetched explanations, typed
        practice answers) when the student glances at another tab and comes
        back, instead of resetting on every revisit.
      -->
      <div class="flex-1 min-w-0">
          <!-- SUMMARY -->
          <div v-show="tab === 'summary'" class="flex flex-col gap-5">
            <YouTubePlayer v-if="youtubeVideoId" :video-id="youtubeVideoId" />
            <div class="rounded-2xl border border-slate-200 dark:border-border-dark p-6">
              <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.summary.fullSummaryTitle") }}</h3>
              <div class="rich-content-block text-slate-600 dark:text-slate-300 text-base" v-html="renderMarkdown(pkg.full_lecture_summary)" @click="onCodeBlockClick"></div>
            </div>
            <div class="flex items-center justify-between">
              <h3 class="font-display font-bold text-xl">{{ t("studyPackage.summary.chaptersTitle") }}</h3>
              <RegenerateButton :package-id="pkg._id" section="summary" @regenerated="(d) => (pkg.summary = d.summary)" />
            </div>
            <div class="flex flex-col gap-6">
              <div v-for="group in summaryGroups" :key="group.title || 'single'">
                <button
                  v-if="group.title"
                  type="button"
                  class="w-full flex items-center gap-3 py-1.5 mb-3 text-left"
                  @click="toggleGroup(group.title)"
                >
                  <ChevronRightIcon class="w-4 h-4 text-slate-400 transition-transform shrink-0" :class="!closedGroups.has(group.title) ? 'rotate-90' : ''" />
                  <span class="badge badge-primary shrink-0">{{ group.title }}</span>
                  <span class="h-px flex-1 bg-slate-200 dark:bg-border-dark"></span>
                  <span class="text-xs text-slate-400 shrink-0">{{ t("studyPackage.summary.chapterCount", { count: group.chapters.length }) }}</span>
                </button>

                <div
                  v-show="!group.title || !closedGroups.has(group.title)"
                  class="relative flex flex-col gap-6 pl-6 before:content-[''] before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-px before:bg-slate-200 dark:before:bg-border-dark"
                >
                  <!-- Restrained-academic redesign (STUDY_NOTES_REDESIGN_SPEC.md §5): the
                       whole chapter body shares ONE reading width so the page reads as one
                       consistent column instead of alternating narrow prose / full-bleed
                       boxes. Only common_mistakes, memory_trick, and exam_tip stay as colored
                       InfoCard callouts — the genuinely alert-worthy fields. key_idea/
                       easy_explanation/advanced_explanation/real_world_analogy render as plain
                       typographic sections (label + paragraph, no box, no extra hue) and
                       formulas use a neutral .formula-card instead of a colored InfoCard —
                       hierarchy through type and spacing, not through competing accent colors.
                       Width fills the column (no max-w-[75ch] clamp) so it doesn't stop short
                       of the available reading area on wide viewports. -->
                  <div v-for="(c, ci) in group.chapters" :key="ci" :id="`chapter-${pkg.summary.indexOf(c)}`" class="relative scroll-mt-24">
                    <span class="absolute -left-6 top-1 w-3.5 h-3.5 rounded-full bg-primary ring-4 ring-primary/15"></span>
                    <p class="font-mono text-xs text-primary mb-0.5">{{ t("studyPackage.chapter.chapterNumber", { n: pkg.summary.indexOf(c) + 1 }) }}</p>
                    <h4 class="font-display font-bold text-lg text-slate-900 dark:text-white mb-3">{{ c.topic_title }}</h4>

                    <div>
                      <p v-if="c.key_idea" class="text-base font-semibold text-slate-900 dark:text-white mb-4 leading-relaxed" v-html="renderLatexText(c.key_idea)"></p>

                      <div class="rich-content-block text-base text-slate-700 dark:text-slate-200 mb-4" v-html="renderMarkdown(c.description)" @click="onCodeBlockClick"></div>

                      <div v-if="c.easy_explanation" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.easyExplanation") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.easy_explanation)"></p>
                      </div>
                      <div v-if="c.advanced_explanation" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.advancedExplanation") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.advanced_explanation)"></p>
                      </div>
                      <div v-if="c.real_world_analogy" class="chapter-subfield">
                        <span class="subfield-label">{{ t("studyPackage.chapter.realWorldAnalogy") }}</span>
                        <p class="text-base text-slate-600 dark:text-slate-300 leading-relaxed" v-html="renderLatexText(c.real_world_analogy)"></p>
                      </div>

                      <div v-if="c.formulas?.length" class="flex flex-col gap-3 mb-4">
                        <div v-for="(f, fi) in c.formulas" :key="fi" class="formula-card">
                          <p class="formula-card-name">{{ f.name }}</p>
                          <div class="text-lg text-slate-900 dark:text-white my-2" v-html="renderBlockFormula(f.formula)"></div>
                          <p class="text-sm text-slate-500 dark:text-slate-400" v-html="renderLatexText(f.variables)"></p>
                          <p class="text-sm text-slate-500 dark:text-slate-400 mt-1.5"><strong>{{ t("studyPackage.formulas.whenToUse") }}</strong> <span v-html="renderLatexText(f.when_to_use)"></span></p>
                          <p v-if="f.example" class="text-sm text-slate-500 dark:text-slate-400 mt-1.5"><strong>{{ t("studyPackage.formulas.example") }}</strong> <span v-html="renderLatexText(f.example)"></span></p>
                        </div>
                      </div>

                      <ul v-if="c.algorithms_or_processes?.length" class="list-decimal list-inside text-base space-y-2 text-slate-600 dark:text-slate-300 mb-3 leading-relaxed">
                        <li v-for="x in c.algorithms_or_processes" :key="x" v-html="renderLatexText(x)"></li>
                      </ul>
                      <p v-for="x in c.code_explained" :key="x" class="flex items-start gap-1.5 text-sm font-mono text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                        <CodeBracketIcon class="w-4 h-4 shrink-0 mt-0.5" /> <span v-html="renderLatexText(x)"></span>
                      </p>

                      <div v-if="c.code_examples?.length" class="mb-4">
                        <CodeExample v-for="(ex, exi) in c.code_examples" :key="exi" :example="ex" />
                      </div>

                      <div v-if="c.examples?.length" class="flex flex-col gap-2 mb-3">
                        <p v-for="x in c.examples" :key="x" class="text-sm text-slate-600 dark:text-slate-300 bg-primary/5 rounded-lg px-4 py-3 leading-relaxed"><strong>{{ t("studyPackage.formulas.example") }}</strong> <span v-html="renderLatexText(x)"></span></p>
                      </div>

                      <div v-if="c.images?.length" class="flex flex-col gap-4 mb-4">
                        <figure v-for="(img, ii) in c.images" :key="ii" class="rounded-xl border border-slate-200 dark:border-border-dark overflow-hidden">
                          <img :src="img.data" :alt="img.caption" class="w-full max-h-96 object-contain bg-slate-50 dark:bg-white/5" loading="lazy" />
                          <figcaption class="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                            <p class="font-semibold text-slate-700 dark:text-slate-300 mb-1">{{ img.caption }}</p>
                            <p class="leading-relaxed" v-html="renderLatexText(img.explanation)"></p>
                          </figcaption>
                        </figure>
                      </div>

                      <div v-for="x in c.diagrams_or_tables_explained" :key="x" class="flex items-start gap-1.5 text-sm text-slate-500 dark:text-slate-400 mb-2 leading-relaxed">
                        <ChartBarIcon class="w-4 h-4 shrink-0 mt-0.5" />
                        <!-- RichContent's root is a v-for fragment (no single root element), so its
                             rendered div(s) become direct flex items here and shrink to their content's
                             intrinsic width by default instead of filling the row -- this wrapper (flex-1
                             so it claims the remaining row width, min-w-0 so the overflow-x-auto Mermaid/
                             table box inside can compute that width instead of overflowing to fit its
                             content) is what makes a diagram actually stretch to the column's right edge. -->
                        <div class="flex-1 min-w-0"><RichContent :text="x" /></div>
                      </div>

                      <ul class="list-disc list-inside text-base text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed mb-4">
                        <li v-for="k in c.key_points" :key="k" v-html="renderLatexText(k)"></li>
                      </ul>

                      <InfoCard v-if="c.common_mistakes?.length" variant="mistake" :icon="XCircleIcon" :title="t('studyPackage.chapter.commonMistakes')" class="mb-3">
                        <ul class="list-disc list-inside space-y-1">
                          <li v-for="x in c.common_mistakes" :key="x" v-html="renderLatexText(x)"></li>
                        </ul>
                      </InfoCard>

                      <InfoCard v-if="c.memory_trick" variant="tip" :icon="SparklesIcon" :title="t('studyPackage.chapter.memoryTrick')" class="mb-3">
                        <p v-html="renderLatexText(c.memory_trick)"></p>
                      </InfoCard>

                      <InfoCard v-if="c.exam_tip" variant="exam" :icon="ClipboardDocumentCheckIcon" :title="t('studyPackage.chapter.examTip')">
                        <p v-html="renderLatexText(c.exam_tip)"></p>
                      </InfoCard>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- CONCEPTS -->
          <div v-show="tab === 'concepts'" class="flex flex-col gap-4">
            <div class="flex justify-end">
              <RegenerateButton :package-id="pkg._id" section="core_concepts" @regenerated="(d) => (pkg.core_concepts = d.core_concepts)" />
            </div>
            <EmptyState v-if="!pkg.core_concepts?.length" :icon="AcademicCapIcon" :title="t('studyPackage.emptySection.title')" :description="t('studyPackage.emptySection.description')" />
            <div v-else class="grid sm:grid-cols-2 xl:grid-cols-3 gap-5">
              <div v-for="c in pkg.core_concepts" :key="c.term" class="rounded-2xl border border-slate-200 dark:border-border-dark p-6">
                <h3 class="font-display font-bold text-lg text-primary mb-2">{{ c.term }}</h3>
                <p class="text-base text-slate-700 dark:text-slate-200 mb-3 leading-relaxed" v-html="renderLatexText(c.definition)"></p>
                <p class="text-sm text-slate-500 dark:text-slate-400 mb-3 leading-relaxed"><strong class="text-slate-600 dark:text-slate-300">{{ t("studyPackage.concepts.whyItMatters") }}</strong> <span v-html="renderLatexText(c.why_it_matters)"></span></p>
                <p v-if="c.common_mistakes" class="text-sm text-danger/90 mb-3 leading-relaxed"><strong>{{ t("studyPackage.concepts.commonMistake") }}</strong> <span v-html="renderLatexText(c.common_mistakes)"></span></p>
                <p class="font-mono text-sm bg-slate-50 dark:bg-white/5 border border-dashed border-slate-200 dark:border-border-dark rounded-lg px-4 py-3 text-slate-500 dark:text-slate-400 leading-relaxed" v-html="renderLatexText(c.example)"></p>
                <InfoCard v-if="c.memory_trick" variant="tip" :icon="SparklesIcon" :title="t('studyPackage.chapter.memoryTrick')" class="mt-3">
                  <p v-html="renderLatexText(c.memory_trick)"></p>
                </InfoCard>
                <p v-if="c.related_concepts?.length" class="text-sm font-mono text-slate-400 mt-3">{{ t("studyPackage.concepts.related") }} {{ c.related_concepts.join(", ") }}</p>
                <ConceptExplainer :package-id="pkg._id" :term="c.term" :definition="c.definition" />
              </div>
            </div>
          </div>

          <!-- NOTES — deliberately framed as the REVISION view, distinct from
               the teaching-first Summary tab (see STUDY_NOTES_SPEC.md §4.3/§21):
               exam_focus and common_misunderstandings lead as InfoCard callouts
               (the same component/variant language chapters already use,
               rather than a one-off bordered box), comparisons render as an
               actual two-column contrast instead of inline prose, and
               processes_or_steps gets numbered step badges — the content
               fields themselves are unchanged, only the presentation. -->
          <div v-show="tab === 'notes'" class="flex flex-col gap-6">
            <div class="flex items-start justify-between gap-4">
              <div>
                <h2 class="font-display font-bold text-xl text-slate-900 dark:text-white">{{ t("studyPackage.notes.revisionTitle") }}</h2>
                <p class="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-2xl leading-relaxed">{{ t("studyPackage.notes.revisionSubtitle") }}</p>
              </div>
              <RegenerateButton :package-id="pkg._id" section="study_notes" @regenerated="(d) => (pkg.study_notes = d.study_notes)" />
            </div>
            <EmptyState v-if="!hasNotesContent" :icon="DocumentTextIcon" :title="t('studyPackage.emptySection.title')" :description="t('studyPackage.emptySection.description')" />
            <template v-else>
            <InfoCard v-if="notes.exam_focus?.length" variant="exam" :icon="FireIcon" :title="t('studyPackage.notes.examFocus')">
              <ul class="rich-content-block list-disc list-inside text-base"><li v-for="x in notes.exam_focus" :key="x" v-html="renderLatexText(x)"></li></ul>
            </InfoCard>

            <div class="grid sm:grid-cols-2 gap-5">
              <div v-if="notes.main_ideas?.length" class="rounded-2xl border border-slate-200 dark:border-border-dark p-7">
                <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.notes.mainIdeas") }}</h3>
                <ul class="rich-content-block list-disc list-inside text-base text-slate-600 dark:text-slate-200"><li v-for="x in notes.main_ideas" :key="x" v-html="renderLatexText(x)"></li></ul>
              </div>
              <div v-if="notes.important_details?.length" class="rounded-2xl border border-slate-200 dark:border-border-dark p-7">
                <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.notes.importantDetails") }}</h3>
                <ul class="rich-content-block list-disc list-inside text-base text-slate-600 dark:text-slate-200"><li v-for="x in notes.important_details" :key="x" v-html="renderLatexText(x)"></li></ul>
              </div>
              <div v-if="notes.formulas_or_rules?.length" class="rounded-2xl border border-slate-200 dark:border-border-dark p-7">
                <h3 class="font-display font-bold text-lg mb-3 flex items-center gap-2"><CalculatorIcon class="w-4 h-4 text-primary" /> {{ t("studyPackage.notes.formulasRules") }}</h3>
                <ul class="rich-content-block list-none text-slate-600 dark:text-slate-200 font-mono text-sm">
                  <li v-for="x in notes.formulas_or_rules" :key="x" v-html="renderLatexText(x)"></li>
                </ul>
              </div>
              <!-- processes_or_steps previously rendered BOTH the browser's native <ol>
                   counter and a manual numbered circle badge with nothing suppressing
                   the native marker, so every step showed two numbers ("1." from the
                   list, "1" from the badge). list-none removes the native marker so the
                   badge is the only number rendered. -->
              <div v-if="notes.processes_or_steps?.length" class="rounded-2xl border border-slate-200 dark:border-border-dark p-7">
                <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.notes.processesSteps") }}</h3>
                <ol class="rich-content-block list-none text-base text-slate-600 dark:text-slate-200">
                  <li v-for="(x, i) in notes.processes_or_steps" :key="x" class="flex gap-3">
                    <span class="shrink-0 w-6 h-6 rounded-full bg-primary/10 text-primary text-xs font-bold flex items-center justify-center mt-0.5">{{ i + 1 }}</span>
                    <span v-html="renderLatexText(x)"></span>
                  </li>
                </ol>
              </div>
              <div v-if="notes.comparisons?.length" class="rounded-2xl border border-slate-200 dark:border-border-dark p-7 sm:col-span-2">
                <h3 class="font-display font-bold text-lg mb-3">{{ t("studyPackage.notes.comparisons") }}</h3>
                <div class="divide-y divide-slate-100 dark:divide-white/5">
                  <div v-for="(c, i) in notes.comparisons" :key="i" class="grid sm:grid-cols-[1fr_auto_1fr] items-center gap-3 py-3.5 first:pt-0 last:pb-0">
                    <p class="font-display font-bold text-slate-900 dark:text-white sm:text-right">{{ c.concept_a }}</p>
                    <p class="text-xs font-mono uppercase tracking-wide text-slate-400 shrink-0 text-center">{{ t("studyPackage.notes.vs") }}</p>
                    <p class="font-display font-bold text-slate-900 dark:text-white">{{ c.concept_b }}</p>
                    <p class="rich-content-block sm:col-span-3 text-sm text-slate-600 dark:text-slate-200" v-html="renderLatexText(c.difference)"></p>
                  </div>
                </div>
              </div>
            </div>

            <InfoCard v-if="notes.common_misunderstandings?.length" variant="mistake" :icon="ExclamationTriangleIcon" :title="t('studyPackage.notes.commonMistakes')">
              <ul class="rich-content-block list-disc list-inside text-base"><li v-for="x in notes.common_misunderstandings" :key="x" v-html="renderLatexText(x)"></li></ul>
            </InfoCard>
            </template>
          </div>

          <!-- ASSESSMENT PENDING/GENERATING/FAILED — shown instead of any of the
               5 panes below until the deferred quiz/flashcards/practice/
               true-false/short-answer half has actually been generated (see
               selectTab()) — UX_AI_OPTIMIZATION_PLAN.md Section 7. -->
          <div v-if="isAssessmentTab(tab) && pkg.assessmentStatus !== 'completed'" class="max-w-xl mx-auto text-center py-16">
            <template v-if="pkg.assessmentStatus === 'failed'">
              <ExclamationTriangleIcon class="w-10 h-10 text-danger mx-auto mb-4" />
              <p class="font-display font-bold text-lg text-slate-900 dark:text-white mb-1.5">{{ t("studyPackage.assessment.failedTitle") }}</p>
              <p class="text-sm text-slate-500 dark:text-slate-400 mb-5">{{ pkg.assessmentError || t("studyPackage.assessment.failedBody") }}</p>
              <button class="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover transition" @click="triggerAssessmentGeneration()">
                {{ t("common.retry") }}
              </button>
            </template>
            <template v-else>
              <ArrowPathIcon class="w-10 h-10 text-primary mx-auto mb-4 animate-spin" />
              <p class="font-display font-bold text-lg text-slate-900 dark:text-white mb-1.5">{{ t("studyPackage.assessment.generatingTitle") }}</p>
              <p class="text-sm text-slate-500 dark:text-slate-400">{{ t("studyPackage.assessment.generatingBody") }}</p>
            </template>
          </div>

          <!-- QUIZ -->
          <div v-show="tab === 'quiz' && pkg.assessmentStatus === 'completed'" class="max-w-xl mx-auto">
            <div class="flex justify-end mb-3">
              <RegenerateButton :package-id="pkg._id" section="quiz" @regenerated="(d) => { pkg.quiz = d.quiz; quizKey++; }" />
            </div>
            <QuizPlayer :key="quizKey" :quiz="pkg.quiz" :package-id="pkg._id" />
          </div>

          <!-- FLASHCARDS -->
          <div v-show="tab === 'flashcards' && pkg.assessmentStatus === 'completed'" class="max-w-xl mx-auto">
            <div class="flex justify-end mb-3">
              <RegenerateButton :package-id="pkg._id" section="flashcards" @regenerated="(d) => { pkg.flashcards = d.flashcards; flashcardsKey++; }" />
            </div>
            <FlashcardDeck :key="flashcardsKey" :flashcards="pkg.flashcards" :package-id="pkg._id" />
          </div>

          <!-- PRACTICE TASKS -->
          <div v-show="tab === 'practice' && pkg.assessmentStatus === 'completed'" class="flex flex-col gap-3">
            <div class="flex justify-end">
              <RegenerateButton :package-id="pkg._id" section="practice_tasks" @regenerated="(d) => (pkg.practice_tasks = d.practice_tasks)" />
            </div>
            <EmptyState v-if="!pkg.practice_tasks?.length" :icon="ClipboardDocumentCheckIcon" :title="t('studyPackage.emptySection.title')" :description="t('studyPackage.emptySection.description')" />
            <div v-for="(task, i) in pkg.practice_tasks" :key="i" class="rounded-2xl border border-slate-200 dark:border-border-dark p-6">
              <span class="badge mb-3" :class="diffTint(task.difficulty)">{{ task.difficulty }}</span>
              <p class="font-medium text-base text-slate-900 dark:text-white mb-3 leading-relaxed" v-html="renderLatexText(task.task)"></p>
              <details class="mb-3 group">
                <summary class="cursor-pointer text-sm font-semibold text-primary list-none flex items-center gap-1">
                  <ChevronRightIcon class="w-4 h-4 group-open:rotate-90 transition-transform" /> {{ t("studyPackage.practice.hint") }}
                </summary>
                <p class="text-base text-slate-500 dark:text-slate-400 mt-2 pl-5 leading-relaxed" v-html="renderLatexText(task.hint)"></p>
              </details>

              <!-- Deterministic, zero-AI-call answer checking (see
                   useAnswerChecking.js) — only shown when this task actually
                   has key_terms to score against; older packages generated
                   before this field existed fall back to the plain
                   hint/solution disclosure below instead. -->
              <template v-if="task.key_terms?.length">
                <div class="flex gap-2 mb-3">
                  <input
                    v-model="practiceAnswers[i]"
                    type="text"
                    :placeholder="t('studyPackage.practice.answerPlaceholder')"
                    class="flex-1 rounded-lg border border-slate-200 dark:border-border-dark bg-slate-50 dark:bg-white/5 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary/40"
                    @keydown.enter="checkPracticeAnswer(i, task)"
                  />
                  <button
                    class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition shrink-0"
                    :disabled="!practiceAnswers[i]?.trim()"
                    @click="checkPracticeAnswer(i, task)"
                  >
                    {{ practiceResults[i] ? t("studyPackage.practice.checkAgain") : t("studyPackage.practice.checkAnswer") }}
                  </button>
                </div>
                <div
                  v-if="practiceResults[i]"
                  class="rounded-xl border-2 p-4 mb-3 text-sm leading-relaxed"
                  :class="practiceResults[i].correct ? 'border-success/40 bg-success/5' : 'border-danger/40 bg-danger/5'"
                >
                  <p class="font-semibold flex items-center gap-1.5 mb-2" :class="practiceResults[i].correct ? 'text-success' : 'text-danger'">
                    <CheckCircleIcon v-if="practiceResults[i].correct" class="w-4 h-4" />
                    <XCircleIcon v-else class="w-4 h-4" />
                    {{ practiceResults[i].correct ? t("studyPackage.practice.correct") : t("studyPackage.practice.incorrect") }}
                  </p>
                  <p class="text-slate-600 dark:text-slate-300"><strong>{{ t("studyPackage.practice.expectedAnswer") }}:</strong> <span v-html="renderLatexText(task.expected_answer)"></span></p>
                </div>
              </template>

              <details class="group">
                <summary class="cursor-pointer text-sm font-semibold text-primary list-none flex items-center gap-1">
                  <ChevronRightIcon class="w-4 h-4 group-open:rotate-90 transition-transform" /> {{ task.key_terms?.length ? t("studyPackage.practice.viewSolution") : t("studyPackage.practice.solution") }}
                </summary>
                <div class="text-base text-slate-600 dark:text-slate-300 mt-2 pl-5 leading-relaxed"><RichContent :text="task.solution" /></div>
              </details>
              <p class="font-mono text-sm text-slate-400 mt-4">{{ t("studyPackage.practice.uses") }} {{ (task.concepts_used || []).join(", ") }}</p>
            </div>
          </div>

          <!-- TRUE/FALSE -->
          <div v-show="tab === 'truefalse' && pkg.assessmentStatus === 'completed'">
            <div class="flex justify-end mb-3">
              <RegenerateButton :package-id="pkg._id" section="true_false_questions" @regenerated="(d) => { pkg.true_false_questions = d.true_false_questions; trueFalseKey++; }" />
            </div>
            <TrueFalseQuiz :key="trueFalseKey" :questions="pkg.true_false_questions" />
          </div>

          <!-- LEARNING PATH -->
          <div v-show="tab === 'path'">
            <EmptyState v-if="!pkg.summary?.length" :icon="MapIcon" :title="t('studyPackage.emptySection.title')" :description="t('studyPackage.emptySection.description')" />
            <LearningPathMap
              v-else
              :package-id="pkg._id"
              :chapters="pkg.summary"
              :objectives="pkg.learning_objectives"
              :prerequisites="pkg.prerequisites"
              :next-steps="pkg.recommended_next_steps"
              @view-summary="goToChapter"
            />
          </div>
      </div>
    </div>
  </div>

  <!-- Outside the loading/error/failed/generating/completed v-if chain
       (deliberately, not nested in the "completed" branch above) so both
       the completed-view delete button and the failed-generation view's
       delete button (line ~30, a separate mutually-exclusive branch) can
       share this one confirmation instead of each needing its own. -->
  <Modal
    v-if="pkg"
    :open="confirmDelete"
    :title="t('studyPackage.deleteModal.title')"
    :confirm-label="t('common.delete')"
    @close="confirmDelete = false"
    @confirm="remove"
  >
    {{ t("studyPackage.deleteModal.body") }}
  </Modal>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onUnmounted, nextTick, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import {
  ArrowLeftIcon, TrashIcon, ChevronRightIcon, ArrowDownTrayIcon,
  FireIcon, CheckCircleIcon, XCircleIcon, BookOpenIcon, AcademicCapIcon, DocumentTextIcon,
  QuestionMarkCircleIcon, Squares2X2Icon, ClipboardDocumentCheckIcon,
  CheckIcon, MapIcon,
  VideoCameraIcon, DocumentIcon, SparklesIcon, ExclamationTriangleIcon, ArrowPathIcon,
  CalculatorIcon, CodeBracketIcon, ChartBarIcon,
} from "@heroicons/vue/24/outline";
import { api } from "../services/api.js";
import { useToastStore } from "../stores/toast.js";
import { useAuthStore } from "../stores/auth.js";
import { downloadMarkdown, downloadJson, openPrintView } from "../composables/useExport.js";
import { renderLatexText, renderBlockFormula } from "../composables/useLatex.js";
import { renderMarkdown } from "../composables/useMarkdown.js";
import { scoreAnswer } from "../composables/useAnswerChecking.js";
import { useI18n } from "../composables/useI18n.js";
import { useClickOutside } from "../composables/useClickOutside.js";
import { useCodeCopy } from "../composables/useCodeCopy.js";
import QuizPlayer from "../components/QuizPlayer.vue";
import FlashcardDeck from "../components/FlashcardDeck.vue";
import TrueFalseQuiz from "../components/TrueFalseQuiz.vue";
import ConceptExplainer from "../components/ConceptExplainer.vue";
import RegenerateButton from "../components/RegenerateButton.vue";
import YouTubePlayer from "../components/YouTubePlayer.vue";
import RichContent from "../components/RichContent.vue";
import CodeExample from "../components/CodeExample.vue";
import LearningPathMap from "../components/LearningPathMap.vue";
import GenerationExperience from "../components/generation/GenerationExperience.vue";
import Modal from "../components/ui/Modal.vue";
import EmptyState from "../components/ui/EmptyState.vue";
import InfoCard from "../components/ui/InfoCard.vue";

const props = defineProps({ id: { type: String, required: true } });
const router = useRouter();
const toast = useToastStore();
const auth = useAuthStore();
const { t } = useI18n();

const pkg = ref(null);
const loading = ref(true);
const error = ref("");
const tab = ref("summary");
const confirmDelete = ref(false);
const retrying = ref(false);
const deleting = ref(false);
const practiceAnswers = reactive({});
const practiceResults = reactive({});
const exportOpen = ref(false);
const exportMenuRef = ref(null);
useClickOutside(exportMenuRef, () => (exportOpen.value = false));
const quizKey = ref(0);
const flashcardsKey = ref(0);
const trueFalseKey = ref(0);
const { onCodeBlockClick } = useCodeCopy();

// Quiz/flashcards/practice/true-false generation is deferred until the user
// actually opens one of these tabs (UX_AI_OPTIMIZATION_PLAN.md Section 7) —
// avoids paying for the assessment half on packages the user never looks
// past the summary of.
const ASSESSMENT_TAB_IDS = ["quiz", "flashcards", "practice", "truefalse"];
function isAssessmentTab(id) {
  return ASSESSMENT_TAB_IDS.includes(id);
}

const tabs = [
  { id: "summary", labelKey: "studyPackage.tabs.summary", icon: BookOpenIcon },
  { id: "concepts", labelKey: "studyPackage.tabs.concepts", icon: AcademicCapIcon },
  { id: "notes", labelKey: "studyPackage.tabs.notes", icon: DocumentTextIcon },
  { id: "quiz", labelKey: "studyPackage.tabs.quiz", icon: QuestionMarkCircleIcon },
  { id: "flashcards", labelKey: "studyPackage.tabs.flashcards", icon: Squares2X2Icon },
  { id: "practice", labelKey: "studyPackage.tabs.practice", icon: ClipboardDocumentCheckIcon },
  { id: "truefalse", labelKey: "studyPackage.tabs.truefalse", icon: CheckIcon },
  { id: "path", labelKey: "studyPackage.tabs.path", icon: MapIcon },
];

// Deterministic (zero-AI-call) practice-task answer checking — see
// useAnswerChecking.js. Keyed by task index within the current
// pkg.practice_tasks array, same pattern as quizKey/etc. above.
function checkPracticeAnswer(i, task) {
  practiceResults[i] = scoreAnswer(practiceAnswers[i], task.key_terms);
}

const youtubeVideoId = computed(() => {
  const url = pkg.value?.source?.type === "youtube" ? pkg.value.source.url : null;
  if (!url) return null;
  const match = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{11})/);
  return match ? match[1] : null;
});

const orderedSourceFilenames = computed(() =>
  [...(pkg.value?.sources || [])].sort((a, b) => a.order - b.order).map((s) => s.filename)
);

// See server/CLAUDE.md's reliability notes — a source that exhausted every
// retry is marked "pending" (not dropped/failed), and the automatic
// recovery sweep keeps retrying it in the background. Polling already
// re-fetches the whole package periodically, so this naturally clears once
// the sweep succeeds, with no extra polling logic needed here.
const pendingSectionCount = computed(() => pkg.value?.generationCheckpoints?.filter((c) => c.status === "pending").length ?? 0);

// Groups consecutive summary chapters by source_title so multi-file
// packages can show one expandable section per uploaded document. A
// single-source package has no source_title at all, so it collapses to one
// untitled group (rendered flat, no toggle).
const summaryGroups = computed(() => {
  const chapters = pkg.value?.summary || [];
  const groups = [];
  for (const c of chapters) {
    const last = groups[groups.length - 1];
    if (last && last.title === (c.source_title || null)) {
      last.chapters.push(c);
    } else {
      groups.push({ title: c.source_title || null, chapters: [c] });
    }
  }
  return groups;
});
const closedGroups = ref(new Set());
function toggleGroup(title) {
  const next = new Set(closedGroups.value);
  if (next.has(title)) next.delete(title);
  else next.add(title);
  closedGroups.value = next;
}

// Learning Path's "Read Chapter" hands back the chapter's index into
// pkg.summary — this switches to the Summary tab (its panes are v-show, so
// the tab must actually become visible before scrollIntoView has anything
// to scroll to) and, if that chapter's source group is currently collapsed,
// expands it first, before smooth-scrolling to the chapter's anchor. Smooth
// behavior comes from the global `html { scroll-behavior: smooth }` rule in
// style.css, not an option passed here.
async function goToChapter(index) {
  tab.value = "summary";
  await nextTick();
  const chapter = pkg.value?.summary?.[index];
  if (chapter?.source_title && closedGroups.value.has(chapter.source_title)) {
    const next = new Set(closedGroups.value);
    next.delete(chapter.source_title);
    closedGroups.value = next;
    await nextTick();
  }
  document.getElementById(`chapter-${index}`)?.scrollIntoView({ block: "start" });
}

const notes = computed(() => pkg.value?.study_notes || {});
const hasNotesContent = computed(() => {
  const n = notes.value;
  return Boolean(
    n.main_ideas?.length || n.important_details?.length || n.formulas_or_rules?.length ||
    n.processes_or_steps?.length || n.comparisons?.length || n.common_misunderstandings?.length || n.exam_focus?.length
  );
});
// Holds the immersive GenerationExperience visible for a brief celebration
// beat after the backend actually reports status:"completed", instead of
// instantly hard-cutting to the finished Study Package view — see
// GenerationExperience.vue's "finished" emit, which fires once its own
// completion flash animation has played.
const celebrating = ref(false);
watch(
  () => pkg.value?.status,
  (status, prev) => {
    if (status === "completed" && prev && prev !== "completed") celebrating.value = true;
  }
);

let pollTimer = null;
let pollFailureCount = 0;
// Guards against the poll loop resurrecting itself after the component has
// unmounted: clearTimeout only cancels a *pending* timer, it can't cancel an
// in-flight api.getPackage() call. If that fetch resolves after unmount, its
// continuation would otherwise still schedule a new setTimeout — a poll loop
// that outlives the page it belongs to. Deliberately separate from
// stopPolling() (which retry() also calls, mid-lifecycle, to restart polling
// a moment later) — this flag is set exactly once, in onUnmounted below, and
// never reset, whereas stopPolling() only ever cancels the pending timer.
let unmounted = false;
// Once a few consecutive polls fail (flaky wifi, a brief server blip), back
// off to a slower interval instead of hammering the API — but keep polling
// indefinitely rather than ever giving up. The background generation job is
// still running server-side regardless of whether *this* browser tab can
// currently reach the API, so permanently stopping here (the previous
// behavior, after 5 failures) could strand the user on a dead-end error
// screen for a package that finishes generating just fine in the
// background — exactly the "stuck forever" symptom, just for a different
// reason than any single request actually being stuck.
const POLL_BACKOFF_THRESHOLD = 5;
function stopPolling() {
  clearTimeout(pollTimer);
  pollTimer = null;
}
// True while either half of the package is still being produced — the main
// teaching generation (status) or the deferred, on-demand assessment half
// (assessmentStatus, see ASSESSMENT_TAB_IDS above) — so polling keeps going
// for whichever one is actually in flight.
function isActivelyGenerating(p) {
  return (
    p.status === "queued" || p.status === "extracting" || p.status === "generating" || p.status === "saving" ||
    p.assessmentStatus === "generating"
  );
}
// A completed package can still have a source or two left "pending", OR a
// degraded teaching synthesis (see server/CLAUDE.md's reliability notes —
// every retry failed, but the rest of the package saved fine either way) —
// the server's own background recovery sweep retries both roughly every 10
// minutes, so polling keeps going here too, just at a much slower cadence
// than an active generation (see pollStatus's own delay choice below) so
// the pendingSectionCount/teachingSynthesisDegraded banners clear on their
// own once recovery succeeds, with no page reload needed.
function hasPendingSections(p) {
  return p.status === "completed" && (p.generationCheckpoints?.some((c) => c.status === "pending") || p.teachingSynthesisStatus === "degraded");
}
// A whole generation can pause into "waiting_for_ai" (AI provider quota
// exhausted — see server/CLAUDE.md's reliability notes and
// routes/packages.js's markWaitingForAi) rather than fail outright; the
// server's background recovery sweep resumes it automatically. Distinct
// from hasPendingSections above: that's a completed package missing a
// couple of trailing sections, this is the whole package not done yet —
// GenerationExperience.vue already renders for any non-"completed" status,
// so no separate template branch is needed here, just keeping polling alive.
function isWaitingForAi(p) {
  return p.status === "waiting_for_ai";
}
function isGenerating(p) {
  return isActivelyGenerating(p) || hasPendingSections(p) || isWaitingForAi(p);
}
async function pollStatus() {
  try {
    const fresh = await api.getPackage(props.id);
    if (unmounted) return;
    if (pollFailureCount >= POLL_BACKOFF_THRESHOLD) toast.success(t("studyPackage.progress.reconnected"));
    pollFailureCount = 0;
    // QuizPlayer derives its current question straight from the `quiz` prop
    // (reactive, no snapshot), so it just works once data arrives. But
    // FlashcardDeck/TrueFalseQuiz each snapshot their array prop into a ref
    // once at setup (`order = ref(props.flashcards.map(...))`, `answers =
    // ref(props.questions.map(...))`) for their own internal state (card
    // order, per-question answers) — since these panes stay mounted the
    // whole time (v-show, never v-if), that snapshot is taken while the
    // prop is still empty (assessment not generated yet) and never updates
    // when the real data lands. Bumping the :key forces a clean remount,
    // the same trick RegenerateButton already uses after a manual
    // regenerate — this just fires it on the pending -> completed
    // transition too.
    if (fresh.assessmentStatus === "completed" && pkg.value?.assessmentStatus !== "completed") {
      quizKey.value++;
      flashcardsKey.value++;
      trueFalseKey.value++;
    }
    pkg.value = fresh;
    if (isGenerating(fresh)) {
      // Active generation still polls tight (1800ms) for a responsive
      // progress bar; a completed package with only pending sections left
      // has nothing moment-to-moment to show, and the server-side recovery
      // sweep only runs every ~10 minutes anyway (see recoverySweep.js), so
      // hammering the server every 1.8s for that whole window would be
      // pure waste — poll it much slower instead.
      pollTimer = setTimeout(pollStatus, isActivelyGenerating(fresh) ? 1800 : 15000);
    }
  } catch (e) {
    if (unmounted) return;
    // A 404 mid-poll means the package itself is gone (soft-deleted, or —
    // formerly — orphaned by the dedup-clone bug that deleted the
    // placeholder doc out from under an id the client already had; see
    // services/structuredLecture.js's updatePackageWithClonedContent).
    // Either way, retrying this id forever behind an ever-more-worrying
    // "connection trouble" toast is actively misleading — the server is
    // reachable and answering correctly, this specific id just isn't there
    // anymore. Stop polling and say so plainly instead of pretending it's a
    // transient network blip.
    if (e.status === 404) {
      stopPolling();
      error.value = t("studyPackage.progress.packageGone");
      return;
    }
    pollFailureCount++;
    if (pollFailureCount === POLL_BACKOFF_THRESHOLD) {
      toast.error(t("studyPackage.progress.connectionTrouble"));
    }
    const delay = pollFailureCount >= POLL_BACKOFF_THRESHOLD ? 10000 : 1800;
    pollTimer = setTimeout(pollStatus, delay);
  }
}

onMounted(async () => {
  try {
    const fresh = await api.getPackage(props.id);
    if (unmounted) return;
    pkg.value = fresh;
    if (isGenerating(pkg.value)) {
      pollTimer = setTimeout(pollStatus, 1800);
    }
  } catch (e) {
    if (!unmounted) error.value = e.message;
  } finally {
    loading.value = false;
  }
});
onUnmounted(() => {
  unmounted = true;
  stopPolling();
});

function diffTint(d) {
  if (d === "easy") return "badge-success";
  if (d === "hard") return "badge-danger";
  return "badge-warning";
}

function doExport(format) {
  exportOpen.value = false;
  const watermark = !auth.isPro;
  if (format === "md") downloadMarkdown(pkg.value, { watermark });
  else if (format === "json") downloadJson(pkg.value);
  else openPrintView(pkg.value, { watermark });
}

async function retry() {
  if (retrying.value || deleting.value) return;
  retrying.value = true;
  error.value = "";
  try {
    await api.retryPackage(props.id);
    if (unmounted) return;
    // Reflect the new status immediately rather than waiting up to 1.8s for
    // the next poll tick — the failed-state screen should switch straight
    // to the in-progress screen the moment the retry is accepted.
    stopPolling();
    pollFailureCount = 0;
    const fresh = await api.getPackage(props.id);
    if (unmounted) return;
    pkg.value = fresh;
    if (isGenerating(pkg.value)) {
      pollTimer = setTimeout(pollStatus, 1800);
    }
  } catch (e) {
    if (!unmounted) toast.error(e.message);
  } finally {
    if (!unmounted) retrying.value = false;
  }
}

// Switching to an assessment tab for the first time kicks off its
// generation on demand (202 + poll, same async pattern as the initial
// package generation) instead of eagerly generating quiz/flashcards/etc. up
// front for every package regardless of whether the user ever looks at them.
async function selectTab(id) {
  tab.value = id;
  if (!isAssessmentTab(id) || !pkg.value) return;
  if (pkg.value.assessmentStatus !== "pending" && pkg.value.assessmentStatus !== "failed") return;
  try {
    pkg.value.assessmentStatus = "generating";
    await api.generateAssessment(props.id);
    if (unmounted) return;
    // pollStatus() only clears pollTimer via stopPolling() when it's
    // explicitly cancelled — when it stops rescheduling itself because
    // isGenerating() went false (e.g. after a failure), pollTimer is left
    // holding a stale, already-fired id. Unconditionally restarting here
    // (same as retry() does) avoids a `pollTimer` truthiness check wrongly
    // concluding a poll loop is still running when it isn't.
    stopPolling();
    pollFailureCount = 0;
    pollTimer = setTimeout(pollStatus, 1800);
  } catch (e) {
    if (unmounted) return;
    pkg.value.assessmentStatus = "failed";
    pkg.value.assessmentError = e.message;
  }
}
function triggerAssessmentGeneration() {
  selectTab(tab.value);
}

async function remove() {
  if (deleting.value || retrying.value) return;
  deleting.value = true;
  try {
    await api.deletePackage(props.id);
    stopPolling();
    toast.success(t("toasts.packageDeleted"));
    // Deliberately NOT resetting deleting/confirmDelete after a successful
    // delete: this component is about to be torn down by the navigation
    // below, so there's nothing left to un-disable it for. Mutating those
    // refs here forces one more reactive re-render of the *leaving*
    // component while AppShell's <Transition mode="out-in"> is mid-flight
    // swapping it for DashboardPage — which was reproducibly corrupting the
    // transition's leave/enter bookkeeping and leaving <RouterView> stuck
    // rendering neither component (a blank <main>) until a hard reload.
    // Awaiting the navigation, rather than firing it and continuing past it
    // in the same tick, keeps this function's own state changes cleanly
    // sequenced before or after the route change, never straddling it.
    await router.push("/dashboard");
  } catch (e) {
    toast.error(e.message);
    confirmDelete.value = false;
    deleting.value = false;
  }
}
</script>

<style scoped>
.badge {
  display: inline-flex; align-items: center;
  font-family: var(--font-mono); font-size: 0.6875rem;
  border: 1px solid rgb(226 232 240); border-radius: 999px;
  padding: 0.2rem 0.65rem; color: rgb(100 116 139);
}
:global(html.dark .badge) { border-color: var(--color-border-dark); color: rgb(148 163 184); }
.badge-primary { background: color-mix(in srgb, var(--color-primary) 10%, transparent); border-color: color-mix(in srgb, var(--color-primary) 30%, transparent); color: var(--color-primary); }
.badge-success { background: color-mix(in srgb, var(--color-success) 10%, transparent); border-color: color-mix(in srgb, var(--color-success) 30%, transparent); color: var(--color-success); }
.badge-warning { background: color-mix(in srgb, var(--color-warning) 12%, transparent); border-color: color-mix(in srgb, var(--color-warning) 35%, transparent); color: #92620a; }
.badge-danger { background: color-mix(in srgb, var(--color-danger) 10%, transparent); border-color: color-mix(in srgb, var(--color-danger) 30%, transparent); color: var(--color-danger); }
.fade-enter-active, .fade-leave-active { transition: opacity 0.12s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
