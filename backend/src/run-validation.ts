import { executeValidationSuite } from "./validation.ts";

const report = executeValidationSuite({ persist: true });
console.log(
  `Validation complete [${report.run_id}]: ${report.passed}/${report.total_cases} passed, ${report.failed} failed`
);
console.log("Evidence written to:");
console.log("  - validation/validation-template.csv");
console.log("  - validation/evidence/validation-run-report.json");
console.log("  - validation/evidence/validation-run-log.txt");
if (!report.all_passed) {
  process.exitCode = 1;
}
