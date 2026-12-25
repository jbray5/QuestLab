"""Plan 156 — the rock a map is cut from, as scene data.

A scene may carry a plan of where rock stands, how high, and whether the open ground
between is roofed. These tests pin what is accepted and what is refused.
"""

import pytest
from pydantic import ValidationError

from domain.map_scene import MAX_SCENE_BYTES, MapScene

PLAN = ["ffff00ffff", "ff000000ff", "f00000000f", "ff0000ffff"]


class TestBedrock:
    """What a scene's ``bedrock`` accepts and refuses."""

    def test_a_plan_is_accepted_and_stored_without_defaults(self):
        stored = MapScene.model_validate({"bedrock": {"rows": PLAN}}).stored()
        assert stored["bedrock"] == {"rows": PLAN}  # the height and the open sky are defaults

    def test_a_roof_over_part_of_it_is_accepted(self):
        part = {
            "rows": PLAN,
            "h": 2.5,
            "roof": 7,
            "under": [[0, 0], [1, 0], [1, 0.8], [0, 0.8]],
        }
        stored = MapScene.model_validate({"bedrock": part}).stored()
        assert stored["bedrock"]["roof"] == 7
        assert stored["bedrock"]["under"][2] == [1.0, 0.8]

    @pytest.mark.parametrize(
        "part",
        [
            {"rows": ["ffff"]},  # one row is not a plan
            {"rows": ["ffff", "fff"]},  # rows of different lengths
            {"rows": ["ffff", "ffgf"]},  # not a hex digit
            {"rows": ["FFFF", "0000"]},  # lower case only
            {"rows": ["f", "0"]},  # a row needs two cells
            {"rows": ["f" * 161, "0" * 161]},
            {"rows": ["ff00"] * 201},
            {"rows": PLAN, "h": 0.1},
            {"rows": PLAN, "h": 4, "roof": 3},  # a roof lower than the rock
            {"rows": PLAN, "roof": 60},
            {"rows": PLAN, "under": [[0, 0], [1, 1]]},  # an outline needs three points
            {"rows": PLAN, "under": [[0, 0], [1.4, 0], [1, 1]]},
            {"rows": PLAN, "what": "x"},  # unknown keys are refused
            {"h": 3},  # no plan at all
        ],
    )
    def test_malformed_plans_are_refused(self, part):
        with pytest.raises(ValidationError):
            MapScene.model_validate({"bedrock": part})

    def test_a_plan_of_a_large_map_fits_the_size_limit(self):
        """Two cells to the square on a 60 by 80 square map still rides a projection."""
        rows = ["f0" * 60] * 160
        stored = MapScene.model_validate({"bedrock": {"rows": rows, "roof": 8}}).stored()
        assert len(stored["bedrock"]["rows"]) == 160

    def test_the_largest_plan_allowed_is_within_the_size_limit(self):
        rows = ["f" * 160] * 200
        assert len("".join(rows)) < MAX_SCENE_BYTES
        MapScene.model_validate({"bedrock": {"rows": rows}})
