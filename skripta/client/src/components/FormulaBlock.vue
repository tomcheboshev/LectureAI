<template>
  <div class="formula-block rich-content-block">
    <p class="formula-block-name">{{ formula.name }}</p>
    <div class="formula-block-eq" v-html="renderBlockFormula(formula.formula)"></div>
    <p v-if="formula.variables" class="formula-block-meta" v-html="renderLatexText(formula.variables)"></p>
    <p v-if="formula.when_to_use" class="formula-block-meta">
      <strong>{{ t("studyPackage.formulas.whenToUse") }}</strong>
      <span v-html="renderLatexText(formula.when_to_use)"></span>
    </p>
    <p v-if="formula.example" class="formula-block-meta">
      <strong>{{ t("studyPackage.formulas.example") }}</strong>
      <span v-html="renderLatexText(formula.example)"></span>
    </p>
  </div>
</template>

<script setup>
import { renderBlockFormula, renderLatexText } from "../composables/useLatex.js";
import { useI18n } from "../composables/useI18n.js";

const { t } = useI18n();

defineProps({
  formula: {
    type: Object,
    required: true,
    validator: (f) => typeof f === "object" && f !== null && "name" in f && "formula" in f,
  },
});
</script>
