# Evidence that would let us check the remaining questions

Please send only the parts you can share. A small, redacted example is enough to investigate an individual failure. To estimate how often it occurs, we also need the eligible changes where it did not occur. You can run the checks locally and share the results without granting repository access.

## Can we reproduce a missed or spurious finding?

- Include the Unslop build, command, runtime, relevant profile settings, finding kind and expected result.
- Supply minimal before and after versions of the original test, its destinations, imported setup and any relevant runner settings. Preserve relative paths, import style, registration order, hooks and test scope. For runner findings, include the actual environment or global stub, restoration and timeout calls.
- For a reported loss, identify the surviving check or explain which behavior was genuinely lost. If possible, include a similar change that should still block. Remove unrelated code and replace secrets with inert placeholders.

## Did the measurements change under the same counting rules?

Please provide the exact first-parent boundaries, the landings included per period, the import and merge exclusions, and the paths considered. Supply the measurement definition or collector version, unit, denominator and both endpoint values. The [comparison format](measurement.md) distinguishes a changed definition from an observed trend.

For diagnostic counts, rerun both endpoints under one deduplication rule if possible. For first-load size, provide the same build manifest or selection method at both endpoints. Keep static declarations separate from executed cases and the inventory of suppressions separate from newly added directives. Missing measurements can stay blank.

## Does a signal add predictive value?

A useful sample contains all eligible landings from a fixed period, including unflagged changes, with the same observation horizon. Please include the following fields or compute the [outcome report](outcomes.md#compare-signals-with-change-size) locally.

| Evidence | Minimum useful information |
| --- | --- |
| Landing | Stable commit identifier, UTC landing time, changed path count, signal indicators at introduction and scan completeness |
| Before merge | Validation status and timestamp when known. Distinguish passed, failed, not run and unknown. |
| Follow-up | Observation cutoff, event time, type, confidence and a source reference. Record a broken build separately from a confirmed production incident. |
| Assessment | Explicitly reviewed absence of a defect through the deadline, when known. Missing reports remain unknown. |
| Coverage | Which changes were reviewed, omitted, pending or unavailable and how the sample was chosen |

Choose the prediction split before looking at later outcomes. A training example needs its entire follow-up to end before that split. Include comparable changes with and without the signal across different path counts and validation statuses. Additional projects and comparable large test edits help address the concentration in the [existing study](matched-outcomes.md).

## Can we verify the deployment environment?

For an enterprise GitHub server, run the [exporter](github-export.md) against an authorized repository and share a sanitized result. Useful details include the GitHub CLI version, whether every page completed, the exit status, record counts and whether links resolve on the selected host. For performance, include the operating system, hardware, commit counts, elapsed time, peak resident memory and output size with an empty cache, a warm cache and a later head.

Please omit credentials, authentication logs, names, private URLs and raw issue bodies. Keep sensitive source, reports and identity mappings under your control. Use consistent pseudonyms across related tables. The CLI needs real commit IDs when joining a feed to Git history, so run that join locally before anonymizing the output.
