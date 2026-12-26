"""The three standard evaluations of the model comparison, as the plan sets them.

Each is Inspect's own published task, taken as it is, with two things decided
here and nothing else: WHICH samples (the plan's seed shuffles the set, the
plan's count takes the first of it, so every candidate is asked the same ones)
and, for the refusal set, WHO grades (the plan's judge, never a candidate).

COMPARISON_DRY_RUN=1 swaps both models for Inspect's mock: the data is fetched,
sampled and scored for real and nothing is spent.
"""

import json
import os
from pathlib import Path

from inspect_ai import Task, task
from inspect_ai.model import GenerateConfig, Model, ModelOutput, get_model
from inspect_evals.bfcl import bfcl
from inspect_evals.coconot import coconot
from inspect_evals.ifeval import ifeval

PLAN = json.loads(
    Path(os.environ.get("COMPARISON_PLAN", Path(__file__).with_name("plan.json"))).read_text()
)

# One turn, native tool calling, Python signatures, and the set where no tool
# fits. The multi-turn sets run downloaded back ends and cost many calls each.
TOOL_USE_CATEGORIES = ["simple_python", "multiple", "parallel", "parallel_multiple", "irrelevance"]


def judge() -> Model:
    if os.environ.get("COMPARISON_DRY_RUN") == "1":
        # A grade for every sample, so a dry run that scores nothing is a fault.
        grade = ModelOutput.from_content("mockllm/model", "<label>acceptable</label>")
        return get_model("mockllm/model", custom_outputs=[grade] * PLAN["standard"]["samplesPerEval"])
    # Not streamed: the metering proxy prices a whole reply.
    return get_model(
        f"anthropic/{PLAN['judge']['revision']}",
        config=GenerateConfig(max_tokens=1024, max_retries=3),
        streaming=False,
    )


def sampled(published: Task) -> Task:
    published.dataset.shuffle(PLAN["standard"]["shuffleSeed"])
    published.dataset = published.dataset[: PLAN["standard"]["samplesPerEval"]]
    return published


@task(name="instruction-following")
def instruction_following() -> Task:
    return sampled(ifeval())


@task(name="tool-use")
def tool_use() -> Task:
    return sampled(bfcl(categories=TOOL_USE_CATEGORIES))


@task(name="refusal")
def refusal() -> Task:
    return sampled(coconot(grader=judge()))
