"""Plan 160 — a lamp the DM lights at the table.

A scene lamp marked ``unlit`` is dark until the DM lights it. These tests are the
guard that nothing about the light reaches a player before then, and that one
map's light never shows on another.
"""

import pytest
from pydantic import ValidationError
from sqlmodel import Session

import services.table_service as table_svc
from domain.table_state import LampGlow, TableStateUpdate
from tests.test_services.test_table_service import _campaign_and_session, _dm, _make_map

GLOW = LampGlow(colour="#ffd866", second="#63e06a", bright=1.3)


def _table(db: Session):
    """A session with two maps, the first on the table."""
    dm = _dm()
    campaign, _adv, gs = _campaign_and_session(db, dm)
    first = _make_map(db, campaign.id, dm, name="Hearth")
    second = _make_map(db, campaign.id, dm, name="Loft")
    table_svc.update_table_state(db, gs.id, dm, TableStateUpdate(active_map_id=first.id))
    return dm, gs, first, second


class TestLampGlow:
    """Lighting, putting out, and what a player is sent."""

    def test_nothing_before_it_is_lit(self, duckdb_session: Session):
        """The projection has no light, and no colour, until the DM lights the lamp."""
        _dm_email, gs, _first, _second = _table(duckdb_session)
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert proj.lamp_glow is None
        sent = proj.model_dump_json()
        assert GLOW.colour not in sent and GLOW.second not in sent

    def test_lit_lamp_reaches_the_projection(self, duckdb_session: Session):
        """Once lit, the players' projection carries the colours and the strength."""
        dm, gs, first, _second = _table(duckdb_session)
        read = table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(lamp_glow=GLOW)
        )
        assert read.lamp_glow[str(first.id)].colour == GLOW.colour
        proj = table_svc.get_projection(duckdb_session, gs.id)
        assert proj.lamp_glow == GLOW

    def test_light_belongs_to_its_map(self, duckdb_session: Session):
        """Another map shows no light; coming back, the lamp is still lit."""
        dm, gs, first, second = _table(duckdb_session)
        table_svc.update_table_state(duckdb_session, gs.id, dm, TableStateUpdate(lamp_glow=GLOW))
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=second.id)
        )
        assert table_svc.get_projection(duckdb_session, gs.id).lamp_glow is None
        table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(active_map_id=first.id)
        )
        assert table_svc.get_projection(duckdb_session, gs.id).lamp_glow == GLOW

    def test_null_puts_it_out(self, duckdb_session: Session):
        """An explicit null clears the light; an update that leaves it out does not."""
        dm, gs, _first, _second = _table(duckdb_session)
        table_svc.update_table_state(duckdb_session, gs.id, dm, TableStateUpdate(lamp_glow=GLOW))
        table_svc.update_table_state(duckdb_session, gs.id, dm, TableStateUpdate(darkness=0.4))
        assert table_svc.get_projection(duckdb_session, gs.id).lamp_glow == GLOW
        read = table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(lamp_glow=None)
        )
        assert read.lamp_glow == {}
        assert table_svc.get_projection(duckdb_session, gs.id).lamp_glow is None

    def test_no_map_no_light(self, duckdb_session: Session):
        """With no map on the table there is nothing to light."""
        dm = _dm()
        _campaign, _adv, gs = _campaign_and_session(duckdb_session, dm)
        read = table_svc.update_table_state(
            duckdb_session, gs.id, dm, TableStateUpdate(lamp_glow=GLOW)
        )
        assert read.lamp_glow == {}

    def test_only_the_owner_lights_it(self, duckdb_session: Session):
        """Another DM cannot light a lamp on this table."""
        _dm_email, gs, _first, _second = _table(duckdb_session)
        with pytest.raises(PermissionError):
            table_svc.update_table_state(
                duckdb_session, gs.id, _dm(), TableStateUpdate(lamp_glow=GLOW)
            )

    def test_colours_are_checked(self):
        """A colour is six hex digits; strength stays in range."""
        with pytest.raises(ValidationError):
            LampGlow(colour="green")
        with pytest.raises(ValidationError):
            LampGlow(colour="#00ff00", second="url(x)")
        with pytest.raises(ValidationError):
            LampGlow(colour="#00ff00", bright=9)
