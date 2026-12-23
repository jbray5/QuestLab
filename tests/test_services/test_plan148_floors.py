"""Plan 148 — floors, hidden floors, a DM-only picture and a grid drawn into the art.

The table projection is what every player screen reads, with no sign-in. These
tests pin what must never be in it: a map's DM-only picture, anything about a
floor the table is not on beyond its name (Plan 149), and anything at all about a hidden floor.
"""

import json
import uuid

import pytest
from sqlmodel import Session

import services.adventure_service as adv_svc
import services.battle_map_service as map_svc
import services.campaign_service as camp_svc
import services.character_service as char_svc
import services.player_service as player_svc
import services.session_service as sess_svc
import services.table_service as table_svc
from domain.battle_map import BattleMapCreate, BattleMapUpdate
from domain.enums import CharacterClass
from domain.table_state import TableStateUpdate, Token

PLAYER_ART = "https://blob.example/ground-players.jpg"
DM_ART = "https://blob.example/ground-keeper-copy.jpg"
CELLAR_ART = "https://blob.example/cellar-players.jpg"
CELLAR_DM_ART = "https://blob.example/cellar-keeper-copy.jpg"


def _dm() -> str:
    return f"dm_{uuid.uuid4().hex[:8]}@example.com"


def _table(db: Session, dm: str):
    """A campaign with one session; returns (campaign, session)."""
    campaign = camp_svc.create_campaign(db, name="C", setting="R", tone="T", dm_email=dm)
    adventure = adv_svc.create_adventure(
        db,
        campaign_id=campaign.id,
        title="Adv",
        synopsis="s",
        tier="Tier1",
        act_count=3,
        dm_email=dm,
    )
    gs = sess_svc.create_session(
        db,
        adventure_id=adventure.id,
        session_number=1,
        title="S1",
        dm_email=dm,
        date_planned=None,
        attending_pc_ids=[],
    )
    return campaign, gs


def _pc(db: Session, campaign_id: uuid.UUID, dm: str, name: str = "Willa"):
    return char_svc.create_character(
        db,
        campaign_id=campaign_id,
        dm_email=dm,
        player_name="P",
        character_name=name,
        race="Human",
        character_class=CharacterClass.FIGHTER,
        level=3,
        score_str=14,
        score_dex=14,
        score_con=14,
        score_int=10,
        score_wis=10,
        score_cha=10,
        hp_max=24,
        hp_current=24,
        ac=15,
        speed=30,
    )


def _ground(db: Session, campaign_id: uuid.UUID, dm: str, **extra):
    """The board's first floor."""
    body = {
        "name": "The Inn",
        "image_url": PLAYER_ART,
        "width": 1600,
        "height": 2000,
        "grid_size": 80,
        **extra,
    }
    return map_svc.create_map(db, campaign_id, dm, BattleMapCreate(**body))


def _cellar(db: Session, campaign_id: uuid.UUID, dm: str, board_id: uuid.UUID, **extra):
    """A second floor of the board."""
    body = {
        "name": "Storeroom",
        "image_url": CELLAR_ART,
        "width": 1200,
        "height": 900,
        "grid_size": 60,
        "board_id": board_id,
        **extra,
    }
    return map_svc.create_map(db, campaign_id, dm, BattleMapCreate(**body))


def _token(ref: str, **extra) -> Token:
    return Token(id=f"t-{ref}", kind="custom", label=ref, x=100, y=100, **extra)


def _projection_text(db: Session, session_id: uuid.UUID) -> str:
    """The whole projection as the JSON a player's browser receives."""
    return json.dumps(table_svc.get_projection(db, session_id).model_dump(mode="json"))


class TestDmPicture:
    """A map's DM-only picture reaches its owner and nobody else."""

    def test_owner_reads_it_back(self, duckdb_session: Session):
        """The DM picture is stored and returned to the DM who owns the map."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, dm_image_url=DM_ART)
        listed = map_svc.list_maps(duckdb_session, campaign.id, dm)
        assert [m.dm_image_url for m in listed] == [DM_ART]
        assert ground.image_url == PLAYER_ART

    def test_projection_never_carries_it(self, duckdb_session: Session):
        """With the map on the table, the projection holds the player picture only."""
        dm = _dm()
        campaign, gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, dm_image_url=DM_ART)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        text = _projection_text(duckdb_session, gs.id)
        assert PLAYER_ART in text
        assert DM_ART not in text
        assert "dm_image" not in text
        assert "keeper" not in text

    def test_other_dm_cannot_read_it(self, duckdb_session: Session):
        """Another DM is refused the library, so the DM picture with it."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        _ground(duckdb_session, campaign.id, dm, dm_image_url=DM_ART)
        with pytest.raises(PermissionError):
            map_svc.list_maps(duckdb_session, campaign.id, _dm())

    def test_it_can_be_taken_off(self, duckdb_session: Session):
        """Sending an empty DM picture clears it."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, dm_image_url=DM_ART)
        cleared = map_svc.update_map(
            duckdb_session, ground.id, dm, BattleMapUpdate(dm_image_url="")
        )
        assert cleared.dm_image_url is None


class TestGridDrawn:
    """A grid drawn into the art."""

    def test_flag_reaches_the_projection(self, duckdb_session: Session):
        """Player screens are told not to draw lines; the grid size still travels."""
        dm = _dm()
        campaign, gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, grid_drawn=True)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        shown = table_svc.get_projection(duckdb_session, gs.id).map
        assert shown.grid_drawn is True
        assert shown.grid_size == 80

    def test_off_unless_set(self, duckdb_session: Session):
        """Every map made before this, and every map that doesn't ask, draws its grid."""
        dm = _dm()
        campaign, gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        assert table_svc.get_projection(duckdb_session, gs.id).map.grid_drawn is False

    def test_a_null_flag_changes_nothing(self, duckdb_session: Session):
        """A client that sends null for a flag leaves it as it was."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, grid_drawn=True)
        same = map_svc.update_map(
            duckdb_session, ground.id, dm, BattleMapUpdate(grid_drawn=None, name="The Old Inn")
        )
        assert same.grid_drawn is True
        assert same.name == "The Old Inn"


class TestBoards:
    """A board is a map and the maps that name it."""

    def test_a_plain_map_has_no_floors(self, duckdb_session: Session):
        """A map nobody gave floors behaves exactly as before."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        assert map_svc.floors_of(duckdb_session, ground) == []

    def test_one_named_floor_is_a_board(self, duckdb_session: Session):
        """A first floor with a floor name is a board with exactly one floor."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm, floor_name="Common room")
        floors = map_svc.floors_of(duckdb_session, ground)
        assert [f.id for f in floors] == [ground.id]

    def test_floors_come_back_in_order(self, duckdb_session: Session):
        """New floors go last; the order can be changed."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        cellar = _cellar(duckdb_session, campaign.id, dm, ground.id)
        loft = _cellar(duckdb_session, campaign.id, dm, ground.id, name="Loft")
        names = [f.name for f in map_svc.floors_of(duckdb_session, cellar)]
        assert names == ["The Inn", "Storeroom", "Loft"]
        map_svc.update_map(duckdb_session, loft.id, dm, BattleMapUpdate(floor_order=1))
        map_svc.update_map(duckdb_session, cellar.id, dm, BattleMapUpdate(floor_order=2))
        names = [f.name for f in map_svc.floors_of(duckdb_session, ground)]
        assert names == ["The Inn", "Loft", "Storeroom"]

    def test_adding_a_floor_names_the_first(self, duckdb_session: Session):
        """The first floor takes its map name in the switcher once there is a second."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        _cellar(duckdb_session, campaign.id, dm, ground.id)
        duckdb_session.refresh(ground)
        assert ground.floor_name == "The Inn"

    def test_a_floor_cannot_have_floors(self, duckdb_session: Session):
        """Only a first floor can be a board."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        cellar = _cellar(duckdb_session, campaign.id, dm, ground.id)
        with pytest.raises(ValueError):
            _cellar(duckdb_session, campaign.id, dm, cellar.id, name="Deeper")

    def test_a_floor_stays_in_its_campaign(self, duckdb_session: Session):
        """A board in another campaign is refused."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        other, _gs2 = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        with pytest.raises(ValueError):
            _cellar(duckdb_session, other.id, dm, ground.id)

    def test_first_floor_with_others_is_not_deleted(self, duckdb_session: Session):
        """Deleting a board's first floor is refused while it has other floors."""
        dm = _dm()
        campaign, _gs = _table(duckdb_session, dm)
        ground = _ground(duckdb_session, campaign.id, dm)
        cellar = _cellar(duckdb_session, campaign.id, dm, ground.id)
        with pytest.raises(map_svc.FloorInUseError):
            map_svc.delete_map(duckdb_session, ground.id, dm)
        assert map_svc.delete_map(duckdb_session, cellar.id, dm) is True
        assert map_svc.delete_map(duckdb_session, ground.id, dm) is True


class TestFloorsOnTheTable:
    """The table follows the DM's floor, and tokens stay on theirs."""

    def _board(self, db: Session, dm: str):
        campaign, gs = _table(db, dm)
        ground = _ground(db, campaign.id, dm)
        cellar = _cellar(db, campaign.id, dm, ground.id)
        return campaign, gs, ground, cellar

    def test_projection_follows_the_active_floor(self, duckdb_session: Session):
        """Switching floors switches the picture, size and grid players get."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        assert table_svc.get_projection(duckdb_session, gs.id).map.image_url == PLAYER_ART
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        shown = table_svc.get_projection(duckdb_session, gs.id).map
        assert (shown.image_url, shown.width, shown.grid_size) == (CELLAR_ART, 1200, 60)

    def test_projection_names_an_open_floor_and_sends_nothing_else_of_it(
        self, duckdb_session: Session
    ):
        """Plan 149: an open floor is listed so the party can walk to it. Not its picture."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        shown = table_svc.get_projection(duckdb_session, gs.id).map
        assert [f.id for f in shown.floors] == [ground.id, cellar.id]
        text = _projection_text(duckdb_session, gs.id)
        assert CELLAR_ART not in text
        # The other floor's id is in the list of floors and nowhere else.
        assert text.count(str(cellar.id)) == 1

    def test_tokens_stay_on_their_floor(self, duckdb_session: Session):
        """A token placed on one floor is not on the other, and keeps its spot."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(
                active_map_id=ground.id,
                tokens=[
                    _token("up", floor=str(ground.id)),
                    _token("down", floor=str(cellar.id)),
                ],
            ),
        )
        up = table_svc.get_projection(duckdb_session, gs.id).tokens
        assert [t.label for t in up] == ["up"]
        assert up[0].floor is None
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        down = table_svc.get_projection(duckdb_session, gs.id).tokens
        assert [(t.label, t.x, t.y) for t in down] == [("down", 100, 100)]
        # Nobody was rescaled onto the smaller floor: both keep their own pixels.
        raw = table_svc.get_table_state(duckdb_session, gs.id, dm).tokens
        assert [(t["label"], t["x"], t["floor"]) for t in raw] == [
            ("up", 100, str(ground.id)),
            ("down", 100, str(cellar.id)),
        ]

    def test_arriving_puts_everyone_on_that_floor(self, duckdb_session: Session):
        """Tokens that came from another map stand on the floor the table arrives at."""
        dm = _dm()
        campaign, gs, _ground_floor, cellar = self._board(duckdb_session, dm)
        road = map_svc.create_map(
            duckdb_session,
            campaign.id,
            dm,
            BattleMapCreate(
                name="Road", image_url="https://blob.example/r.jpg", width=2400, height=1800
            ),
        )
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(active_map_id=road.id, tokens=[_token("a"), _token("b")]),
        )
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        raw = table_svc.get_table_state(duckdb_session, gs.id, dm).tokens
        assert {t["floor"] for t in raw} == {str(cellar.id)}
        # Plan 96 still carries them across by fraction: 100/2400 of 1200.
        assert raw[0]["x"] == 50
        assert len(table_svc.get_projection(duckdb_session, gs.id).tokens) == 2

    def test_a_token_with_no_floor_goes_everywhere(self, duckdb_session: Session):
        """A token placed before floors existed shows on whichever floor is up."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        # Written with the map already up, so nothing gives it a floor.
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(tokens=[_token("old")])
        )
        state = table_svc.get_table_state(duckdb_session, gs.id, dm)
        assert state.tokens[0].get("floor") is None
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        assert len(table_svc.get_projection(duckdb_session, gs.id).tokens) == 1

    def test_shelf_holds_the_board_once(self, duckdb_session: Session):
        """Going to a floor shelves its board, not the floor."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id)
        )
        assert table_svc.get_table_state(duckdb_session, gs.id, dm).map_shelf == [str(ground.id)]

    def test_player_cannot_move_a_token_on_another_floor(self, duckdb_session: Session):
        """A player's own token moves only while it is on the floor they can see."""
        dm = _dm()
        campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        pc = _pc(duckdb_session, campaign.id, dm)
        mine = Token(
            id="pc-1", kind="pc", ref_id=str(pc.id), label="Willa", x=10, y=10, floor=str(cellar.id)
        )
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=ground.id, tokens=[mine])
        )
        with pytest.raises(ValueError):
            player_svc.move_own_token(duckdb_session, pc.id, gs.id, 300, 300)
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        moved = player_svc.move_own_token(duckdb_session, pc.id, gs.id, 300, 300)
        assert (moved["x"], moved["y"]) == (300, 300)


class TestHiddenFloors:
    """A hidden floor does not exist for players until the DM reveals it."""

    def _board(self, db: Session, dm: str):
        campaign, gs = _table(db, dm)
        ground = _ground(db, campaign.id, dm)
        cellar = _cellar(
            db, campaign.id, dm, ground.id, floor_hidden=True, dm_image_url=CELLAR_DM_ART
        )
        table_svc.update_table_state(db, gs.id, dm, TableStateUpdate(active_map_id=ground.id))
        return campaign, gs, ground, cellar

    def test_it_cannot_go_on_the_table(self, duckdb_session: Session):
        """Putting a hidden floor on the table is refused, and the table stays put."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        with pytest.raises(ValueError):
            table_svc.update_table_state(
                duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
            )
        assert table_svc.get_table_state(duckdb_session, gs.id, dm).active_map_id == ground.id

    def test_nothing_about_it_reaches_players(self, duckdb_session: Session):
        """With tokens waiting on it, the projection has no trace of the hidden floor."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(
                tokens=[
                    _token("here", floor=str(ground.id)),
                    _token("waiting below", floor=str(cellar.id)),
                ]
            ),
        )
        text = _projection_text(duckdb_session, gs.id)
        for secret in (str(cellar.id), "Storeroom", CELLAR_ART, CELLAR_DM_ART, "waiting below"):
            assert secret not in text
        assert "hidden" not in text
        assert [t.label for t in table_svc.get_projection(duckdb_session, gs.id).tokens] == ["here"]

    def test_reveal_makes_it_a_floor_like_any_other(self, duckdb_session: Session):
        """After the DM reveals it, the table can go there and its tokens show."""
        dm = _dm()
        _campaign, gs, _ground_floor, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(tokens=[_token("waiting below", floor=str(cellar.id))]),
        )
        map_svc.update_map(duckdb_session, cellar.id, dm, BattleMapUpdate(floor_hidden=False))
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=cellar.id)
        )
        shown = table_svc.get_projection(duckdb_session, gs.id)
        assert shown.map.image_url == CELLAR_ART
        assert [t.label for t in shown.tokens] == ["waiting below"]
        assert CELLAR_DM_ART not in _projection_text(duckdb_session, gs.id)

    def test_a_floor_on_the_table_cannot_be_hidden(self, duckdb_session: Session):
        """Hiding the floor players are looking at is refused."""
        dm = _dm()
        _campaign, _gs, ground, _cellar_floor = self._board(duckdb_session, dm)
        with pytest.raises(map_svc.FloorInUseError):
            map_svc.update_map(duckdb_session, ground.id, dm, BattleMapUpdate(floor_hidden=True))

    def test_a_hidden_active_map_shows_no_map(self, duckdb_session: Session):
        """Should a hidden floor ever be found active, players get no map and none of its tokens."""
        dm = _dm()
        _campaign, gs, ground, cellar = self._board(duckdb_session, dm)
        table_svc.update_table_state(
            duckdb_session,
            gs.id,
            dm,
            TableStateUpdate(
                tokens=[
                    _token("above", floor=str(ground.id)),
                    _token("waiting below", floor=str(cellar.id)),
                ]
            ),
        )
        # Forced past the service, as only a bug or a hand-edited row could.
        from db.repos.table_state_repo import TableStateRepo

        state = TableStateRepo.get_by_session(duckdb_session, gs.id)
        state.active_map_id = cellar.id
        TableStateRepo.save(duckdb_session, state)
        shown = table_svc.get_projection(duckdb_session, gs.id)
        assert shown.map is None
        assert shown.tokens == []
        assert CELLAR_ART not in _projection_text(duckdb_session, gs.id)
