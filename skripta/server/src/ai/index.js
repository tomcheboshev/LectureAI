// Barrel — the public surface routes/packages.js (the only external
// consumer of this directory) actually needs, so everything internal to
// ai/ (provider selection, pipeline stages, generation orchestration) stays
// free to move without touching a route.
export { generateTeachingOnly, generateAssessmentForPackage } from "./generation/fullGeneration.js";
export { generateStudyPackageChunked } from "./generation/chunkedGeneration.js";
export { extractImageText, explainConcept } from "./generation/chatAndExplain.js";
export { regenerateSectionCore } from "./generation/sectionGeneration.js";
export { splitTextIntoChunks } from "./pipeline/chunking.js";
