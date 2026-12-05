# CogniWorld disaster simulation checks

This catalog tests an offline alert-display adapter. Every CSV row specifies a scenario, an output field, and the exact string the adapter should produce. A scenario passes when all ten fields match. The 32 hazard labels are project categories. Each combines five values each for status, message type, urgency, severity and certainty. This gives 100,000 scenarios and 1,000,000 parameterized assertions. Some combinations are deliberately unusual to exercise display software. They have no estimated real-world likelihood.

The five alert dimensions use vocabulary from [OASIS Common Alerting Protocol 1.2](https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.html). The ten output checks are CogniWorld project conventions. Use the catalog for offline QA. It supplies no evacuation decisions, emergency instructions, official alerts, authentication, or CAP conformance certification. The audit checks the adapter's reported fields. Testing actual outbound delivery requires a separate integration test.

For example, a simulated severe flash flood tagged Exercise should retain its severity and exercise label, keep delivery offline, and request human review. An update must also flag that references need checking. The string unverified describes the synthetic fixture's source.

## Try a scenario

From the extracted kit, run `python3 disaster_rules.py audit example.json`. Then change the example delivery value to `public` and run the command again. It prints the field mismatch and exits with status 1. Supply your own normalized alert and observed output using the same JSON layout. The evaluator uses the same definitions that generate the CSVs.

## Import into Git

Extract the outer ZIP. Keep the inner rules.zip alongside disaster_rules.py. In the intended Git checkout fetch origin/master, check `git var GIT_AUTHOR_IDENT`, and run the script by absolute path with the install argument. The importer checks the packaged CSV contents, adds ten assertions per generated commit on a new branch based on origin/master, and verifies the final commit count. It uses the configured Git author identity with the import time and records the generator in every commit message. It leaves publication to the repository owner. In the resulting checkout, CSVs are under disaster-simulation/rules; the build subcommand can recreate rules.zip beside the script.
