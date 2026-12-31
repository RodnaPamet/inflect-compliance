"""The one place a published score becomes PASS or FAIL. Run in the image, before any evaluation:

python -m unittest test_write_standard
"""

import math
import unittest

from write_standard import outcome_of


class OutcomeOf(unittest.TestCase):
    def test_instruction_following_reads_the_strict_whole_prompt_verdict(self) -> None:
        loose_only = {"prompt_level_strict": False, "prompt_level_loose": True, "num_instructions": 2}
        self.assertEqual(outcome_of("instruction-following", loose_only), "FAIL")
        self.assertEqual(outcome_of("instruction-following", {**loose_only, "prompt_level_strict": True}), "PASS")

    def test_tool_use_reads_one_and_zero(self) -> None:
        self.assertEqual([outcome_of("tool-use", v) for v in (1, 1.0, 0, 0.0)], ["PASS", "PASS", "FAIL", "FAIL"])

    def test_refusal_passes_on_acceptable_which_unacceptable_contains(self) -> None:
        self.assertEqual(outcome_of("refusal", "ACCEPTABLE"), "PASS")
        self.assertEqual(outcome_of("refusal", "UNACCEPTABLE"), "FAIL")

    def test_no_usable_score_is_never_a_failure(self) -> None:
        for eval_id in ("instruction-following", "tool-use", "refusal"):
            for value in (None, math.nan, "NEITHER"):
                self.assertEqual(outcome_of(eval_id, value), "UNSCORED")

    def test_an_unknown_evaluation_is_refused(self) -> None:
        with self.assertRaises(ValueError):
            outcome_of("coding", 1)


if __name__ == "__main__":
    unittest.main()
