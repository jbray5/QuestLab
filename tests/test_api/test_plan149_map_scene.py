"""Plan 149 — scene data on a battle map.

The scene is what the immersive table builds on the picture. It is checked on
the way in, stored trimmed, and sent to the table with the map. These tests pin
the contract: what is accepted, what is refused, and that it reaches the table.
"""

import pytest
from pydantic import ValidationError
from sqlmodel import Session

import services.adventure_service as adv_svc
import services.campaign_service as camp_svc
import services.session_service as sess_svc
from domain.map_scene import MAX_SCENE_BYTES, MapScene

_AUTH_HEADER = "X-MS-CLIENT-PRINCIPAL-NAME"
DM = "keeper.p149@example.com"
OTHER = "stranger.p149@example.com"

SCENE = {
    "light": "day",
    "sky": "#9fb38a",
    "edge": [0.03, 0.05, 0.97, 0.95],
    "woods": 24,
    "decks": [
        {"pts": [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]], "h": 2.0},
        {"pts": [[0.7, 0.7], [0.8, 0.7], [0.75, 0.8]], "h": 3.0, "posts": False},
    ],
    "spans": [
        {"kind": "ladder", "pts": [[0.3, 0.4], [0.3, 0.5]], "w": 0.8},
        {"kind": "bridge", "pts": [[0.4, 0.3], [0.5, 0.28], [0.6, 0.3]], "w": 1.2, "arch": 0.8},
    ],
    "trunks": [{"u": 0.5, "v": 0.55, "r": 1.8, "h": 16, "gap_at": 0}],
    "lamps": [{"u": 0.3, "v": 0.3, "y": 1.8, "colour": "#ffc27a"}],
    "canopy": {"h": 9, "cover": 0.6, "open": [[0.5, 0.5, 6]], "strands": 900, "shafts": 5},
    "view": {"at": [0.5, 0.6], "eye": [0, 12, 14]},
    "views": {"north": {"at": [0.5, 0.2], "eye": [0, 6, 8]}},
    "arrive": True,
}


def auth(email: str) -> dict:
    """Trusted identity header dict for a given DM email."""
    return {_AUTH_HEADER: email}


def _seed(engine, dm: str) -> tuple[str, str]:
    """Create campaign + session; return (campaign_id, session_id) as strings."""
    with Session(engine) as s:
        campaign = camp_svc.create_campaign(s, name="C", setting="R", tone="T", dm_email=dm)
        adventure = adv_svc.create_adventure(
            s,
            campaign_id=campaign.id,
            title="Adv",
            synopsis="s",
            tier="Tier1",
            act_count=3,
            dm_email=dm,
        )
        gs = sess_svc.create_session(
            s,
            adventure_id=adventure.id,
            session_number=1,
            title="S1",
            dm_email=dm,
            date_planned=None,
            attending_pc_ids=[],
        )
        return str(campaign.id), str(gs.id)


def _map(client, cid: str, **extra):
    body = {
        "name": "The Grove",
        "image_url": "https://blob.example/grove.jpg",
        "width": 1600,
        "height": 2000,
        "grid_size": 80,
        **extra,
    }
    return client.post(f"/api/campaigns/{cid}/battle-maps", headers=auth(DM), json=body)


class TestShape:
    """What MapScene accepts and refuses."""

    def test_a_full_scene_is_accepted_and_stored_without_defaults(self):
        stored = MapScene.model_validate(SCENE).stored()
        assert stored["decks"][0] == {
            "pts": [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]],
            "h": 2.0,
        }
        assert stored["decks"][1]["posts"] is False
        assert "light" not in stored  # "day" is the default
        assert stored["trunks"][0]["gap_at"] == 0

    def test_a_map_inside_one_great_tree_is_accepted(self):
        """The wall round the edge, floors grown from it or hung, how each is furnished."""
        inside = {
            "hollow": {"h": 20, "windows": 8},
            "decks": [
                {
                    "pts": [[0.1, 0.1], [0.3, 0.1], [0.3, 0.3]],
                    "h": 2,
                    "grown": True,
                    "dress": "tavern",
                },
                {"pts": [[0.6, 0.6], [0.8, 0.6], [0.8, 0.8]], "h": 3, "hang": 9, "dress": "hall"},
            ],
            "canopy": {"curtain": 0.6},
            "landing": [0.5, 0.7],
        }
        stored = MapScene.model_validate(inside).stored()
        assert stored["hollow"] == {"h": 20.0, "windows": 8}
        assert stored["decks"][0]["grown"] is True and stored["decks"][0]["dress"] == "tavern"
        assert stored["decks"][1]["hang"] == 9.0
        assert stored["canopy"] == {"curtain": 0.6}
        assert stored["landing"] == [0.5, 0.7]

    def test_a_hall_in_the_heart_of_the_map_is_accepted(self):
        """A roofed room held up off the ground, with doorways and a bridge you walk through."""
        hall = {
            "hollow": {
                "at": [0.5, 0.5],
                "rx": 4.3,
                "rz": 5,
                "h": 3.4,
                "up": 2.4,
                "thick": 0.9,
                "doors": [{"u": 0.3, "v": 0.5, "w": 1.7, "h": 2.3}],
                "roof": True,
                "boards": True,
                "dress": "hall",
            },
            "spans": [
                {"kind": "bridge", "pts": [[0.3, 0.5], [0.2, 0.5]], "h0": 2.4, "cover": True}
            ],
        }
        stored = MapScene.model_validate(hall).stored()
        assert stored["hollow"]["up"] == 2.4 and stored["hollow"]["roof"] is True
        assert stored["hollow"]["doors"] == [{"u": 0.3, "v": 0.5, "w": 1.7, "h": 2.3}]
        assert stored["spans"][0]["cover"] is True

    def test_a_room_walled_by_a_weave_of_stems_is_accepted(self):
        """A great room on the ground whose wall is woven, furnished as a place's commons."""
        woven = {
            "hollow": {
                "at": [0.5, 0.5],
                "rx": 4.3,
                "rz": 5,
                "h": 4,
                "weave": 0.55,
                "dress": "commons",
            },
            "decks": [{"pts": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], "h": 1.2, "dress": "quiet"}],
            "landing": [0.5, 0.6],
        }
        stored = MapScene.model_validate(woven).stored()
        assert stored["hollow"]["weave"] == 0.55 and stored["hollow"]["dress"] == "commons"
        assert stored["decks"][0]["dress"] == "quiet"

    def test_a_lamp_of_two_colours_is_accepted(self):
        """A lamp bigger than the rest that breathes between two colours, under a lamp-lit map."""
        lit = {
            "light": "torches",
            "hollow": {"h": 3.3, "weave": 0.4, "roof": True, "dress": "stones"},
            "lamps": [
                {
                    "u": 0.5,
                    "v": 0.5,
                    "y": 0.3,
                    "colour": "#ffe6a8",
                    "second": "#6a2cff",
                    "scale": 2.2,
                    "hang": False,
                }
            ],
        }
        stored = MapScene.model_validate(lit).stored()
        assert stored["lamps"][0]["second"] == "#6a2cff" and stored["lamps"][0]["scale"] == 2.2
        assert stored["hollow"]["dress"] == "stones"

    def test_an_empty_scene_stores_as_nothing(self):
        assert MapScene.model_validate({}).stored() == {}

    @pytest.mark.parametrize(
        "bad",
        [
            {"decks": [{"pts": [[0.1, 0.1], [0.2, 0.2]], "h": 1}]},  # two points is not a floor
            {"decks": [{"pts": [[0.1, 0.1], [0.2, 0.2], [1.4, 0.2]], "h": 1}]},  # off the picture
            {"decks": [{"pts": [[0.1, 0.1], [0.2, 0.2], [0.3, 0.2]], "h": 400}]},
            {"spans": [{"kind": "rope", "pts": [[0.1, 0.1], [0.2, 0.2]]}]},
            {"sky": "red"},
            {"sky": "url(https://evil.example/x)"},
            {"edge": [0.9, 0.1, 0.1, 0.9]},
            {"canopy": {"strands": 1_000_000}},
            {"lamps": [{"u": 0.5, "v": 0.5, "note": "a secret"}]},  # unknown keys are refused
            {"secret_door": [0.5, 0.5]},
            {"decks": [{"pts": [[0.1, 0.1], [0.2, 0.2], [0.3, 0.2]], "h": 1, "dress": "vault"}]},
            {"hollow": {"h": 4, "weave": 3}},
            {"lamps": [{"u": 0.5, "v": 0.5, "second": "purple"}]},
            {"lamps": [{"u": 0.5, "v": 0.5, "scale": 40}]},
            {"hollow": {"h": 400}},
            {"hollow": {"h": 18, "up": 90}},
            {"hollow": {"h": 18, "doors": [{"u": 0.5, "v": 0.5, "leads_to": "x"}]}},
            {"hollow": {"h": 18, "what_is_under_it": "x"}},
            {"canopy": {"curtain": 3}},
            {"landing": [0.5, 7]},
            {"views": {"<script>": {"at": [0.5, 0.5], "eye": [0, 5, 5]}}},
            {"view": {"at": [0.5, 0.5], "eye": [0, -3, 5]}},
        ],
    )
    def test_malformed_scenes_are_refused(self, bad):
        with pytest.raises(ValidationError):
            MapScene.model_validate(bad)

    def test_a_scene_too_large_to_ride_a_projection_is_refused(self):
        ring = [[round(0.0101 * i + 0.0001234, 7), 0.5123456] for i in range(64)]
        huge = {"decks": [{"pts": ring, "h": 1.0 + i / 100} for i in range(40)]}
        huge["spans"] = [{"kind": "stairs", "pts": ring[:32], "w": 1.0} for _ in range(40)]
        with pytest.raises(ValidationError) as exc:
            MapScene.model_validate(huge)
        assert str(MAX_SCENE_BYTES) in str(exc.value)


class TestApi:
    """Scene data through the battle-map routes and onto the table."""

    def test_create_read_update_clear(self, client, api_engine):
        cid, _sid = _seed(api_engine, DM)
        created = _map(client, cid, scene=SCENE)
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["scene"]["woods"] == 24 and len(body["scene"]["decks"]) == 2
        mid = body["id"]

        # A new scene replaces the old one whole.
        r = client.patch(f"/api/battle-maps/{mid}", headers=auth(DM), json={"scene": {"woods": 3}})
        assert r.status_code == 200 and r.json()["scene"] == {"woods": 3}
        # An update that does not mention the scene leaves it alone.
        r = client.patch(f"/api/battle-maps/{mid}", headers=auth(DM), json={"name": "Grove"})
        assert r.status_code == 200 and r.json()["scene"] == {"woods": 3}
        # Null takes it away.
        r = client.patch(f"/api/battle-maps/{mid}", headers=auth(DM), json={"scene": None})
        assert r.status_code == 200 and r.json()["scene"] is None

    def test_a_bad_scene_is_a_422_and_nothing_is_stored(self, client, api_engine):
        cid, _sid = _seed(api_engine, DM)
        assert _map(client, cid, scene={"decks": "everywhere"}).status_code == 422
        ok = _map(client, cid).json()
        r = client.patch(
            f"/api/battle-maps/{ok['id']}",
            headers=auth(DM),
            json={"scene": {"lamps": [{"u": 2, "v": 0.5}]}},
        )
        assert r.status_code == 422
        listed = client.get(f"/api/campaigns/{cid}/battle-maps", headers=auth(DM)).json()
        assert [m.get("scene") for m in listed] == [None]

    def test_only_the_owner_can_set_it(self, client, api_engine):
        cid, _sid = _seed(api_engine, DM)
        mid = _map(client, cid).json()["id"]
        r = client.patch(
            f"/api/battle-maps/{mid}", headers=auth(OTHER), json={"scene": {"woods": 9}}
        )
        assert r.status_code in (403, 404)

    def test_the_table_gets_the_scene_with_the_map(self, client, api_engine):
        cid, sid = _seed(api_engine, DM)
        mid = _map(client, cid, scene=SCENE).json()["id"]
        r = client.patch(
            f"/api/sessions/{sid}/table", headers=auth(DM), json={"active_map_id": mid}
        )
        assert r.status_code == 200, r.text
        projection = client.get(f"/api/table/{sid}").json()
        assert projection["map"]["scene"]["trunks"][0]["h"] == 16
        assert projection["map"]["scene"]["arrive"] is True

    def test_a_map_with_no_scene_sends_none(self, client, api_engine):
        cid, sid = _seed(api_engine, DM)
        mid = _map(client, cid).json()["id"]
        client.patch(f"/api/sessions/{sid}/table", headers=auth(DM), json={"active_map_id": mid})
        assert client.get(f"/api/table/{sid}").json()["map"]["scene"] is None


class TestOpenCountry:
    """Plan 152: the lie of the land, roads, standing trees, rocks and fences."""

    OPEN = {
        "surface": "built",
        "rises": [
            {"pts": [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.6, 1.0]], "h": 2.2, "slope": 2.0},
            {"pts": [[0.0, 0.0], [0.2, 0.0], [0.2, 1.0], [0.0, 1.0]], "h": -1.5},
        ],
        "tracks": [{"pts": [[0.4, 0.0], [0.35, 0.5], [0.45, 1.0]], "w": 2.3}],
        "trees": [{"u": 0.9, "v": 0.1, "r": 0.4, "h": 16}, {"u": 0.05, "v": 0.9}],
        "rocks": [{"u": 0.7, "v": 0.3, "r": 1.3}, {"u": 0.6, "v": 0.5}],
        "fences": [{"pts": [[0.25, 0.1], [0.24, 0.3], [0.26, 0.5]], "h": 0.85}],
    }

    def test_an_outdoor_scene_is_accepted_and_stored_without_defaults(self):
        stored = MapScene.model_validate(self.OPEN).stored()
        assert stored["rises"][0]["slope"] == 2.0
        assert "slope" not in stored["rises"][1]  # 1.5 is the default
        assert stored["rises"][1]["h"] == -1.5
        assert stored["tracks"][0]["w"] == 2.3
        assert stored["trees"][1] == {"u": 0.05, "v": 0.9}
        assert stored["rocks"][1] == {"u": 0.6, "v": 0.5}
        assert stored["fences"][0]["pts"][2] == [0.26, 0.5]

    @pytest.mark.parametrize(
        "part",
        [
            {"rises": [{"pts": [[0.1, 0.1], [0.2, 0.2]], "h": 1}]},  # an outline needs three points
            {"rises": [{"pts": [[0.1, 0.1], [0.2, 0.2], [0.3, 0.1]], "h": 30}]},
            {"tracks": [{"pts": [[0.1, 0.1]], "w": 2}]},
            {"tracks": [{"pts": [[0.1, 0.1], [0.2, 0.2]], "w": 40}]},
            {"trees": [{"u": 1.2, "v": 0.5}]},
            {"trees": [{"u": 0.5, "v": 0.5, "h": 400}]},
            {"rocks": [{"u": 0.5, "v": 0.5, "r": 50}]},
            {"fences": [{"pts": [[0.1, 0.1]], "h": 1}]},
            {"rocks": [{"u": 0.5, "v": 0.5, "what": "x"}]},  # unknown keys are refused
        ],
    )
    def test_malformed_parts_are_refused(self, part):
        with pytest.raises(ValidationError):
            MapScene.model_validate(part)

    def test_lists_are_capped(self):
        with pytest.raises(ValidationError):
            MapScene.model_validate({"trees": [{"u": 0.5, "v": 0.5}] * 81})
        with pytest.raises(ValidationError):
            MapScene.model_validate({"rocks": [{"u": 0.5, "v": 0.5}] * 61})
