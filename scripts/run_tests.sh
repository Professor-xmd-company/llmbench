#!/usr/bin/env bash
# Full test suite (Phase 2 adapter, Phase 3 LLM strategy, Phase 5 fairness).
# Each stage starts its own gateway on a free port and cleans up.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LUMI_PY="${LUMI_PY:-/home/user/.venvs/lumibot/bin/python}"
FAIL=0

echo "################ PHASE 2: trivial adapter test ################"
(cd "$ROOT/lumibot_side" && "$LUMI_PY" -u run_trivial_test.py --interval 5)
[ $? -ne 0 ] && { echo "PHASE 2 FAILED"; FAIL=1; }

echo "################ PHASE 3: LLM strategy (mock + broken) #########"
(cd "$ROOT/lumibot_side" && "$LUMI_PY" -u run_llm_test.py)
[ $? -ne 0 ] && { echo "PHASE 3 FAILED"; FAIL=1; }

echo "################ PHASE 5: benchmark shared ####################"
(cd "$ROOT" && "$LUMI_PY" -u lumibot_side/run_benchmark.py --mode shared --iterations 12)
[ $? -ne 0 ] && { echo "SHARED FAILED"; FAIL=1; }

echo "################ PHASE 5: fairness probe (isolated) ###########"
(cd "$ROOT" && "$LUMI_PY" -u lumibot_side/run_benchmark.py --mode isolated --probe --iterations 10)
[ $? -ne 0 ] && { echo "PROBE FAILED"; FAIL=1; }

echo "################ PHASE 5: benchmark isolated ##################"
(cd "$ROOT" && "$LUMI_PY" -u lumibot_side/run_benchmark.py --mode isolated --iterations 12)
[ $? -ne 0 ] && { echo "ISOLATED FAILED"; FAIL=1; }

if [ "$FAIL" -eq 0 ]; then
  echo "ALL TEST SUITES PASSED"
else
  echo "SOME TEST SUITES FAILED"
fi
exit $FAIL
