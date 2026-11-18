"""T204: the one notion of a power feed on the server (`app.feeds`; `isFeedCode` in the rules)."""

from app.feeds import FEED_CODES, feed_code_of_label, feed_label, is_feed_code, is_single_row
from app.jobs import seed_import as si


def test_feed_codes_and_their_sources():
    assert FEED_CODES == ("120V", "277V", "208V")
    assert [is_feed_code(c) for c in ("120V", "277V", "208V", "480V", "0-10V", "X", "", None)] == [
        True,
        True,
        True,
        True,
        False,
        False,
        False,
        False,
    ]
    assert [feed_label(c) for c in FEED_CODES] == ["120v Power", "277v Power", "208v Power"]
    assert feed_code_of_label("277V Power") == "277V" and feed_code_of_label("Fixtures") is None
    assert [is_single_row(c) for c in ("P", "0-10V", "208V", "X", "D")] == [
        True,
        True,
        True,
        False,
        False,
    ]


def test_the_master_import_reads_every_feed():
    """A feed row's From is its source (`120v Power`, `277v Power`): the endpoint is the To
    device and the far end that source's placeholder (seed_import)."""
    assert si.feed_of_text("120v Power") == "120V"
    assert si.feed_of_text("277V Power") == "277V"
    assert si.feed_of_text("100-277V") is None  # a range is no source
    assert si.feed_of_text("P-NSPS-D Power Supply") is None
    labels = dict(si.SEED_PLACEHOLDERS)
    assert labels["120v Power"] == labels["277v Power"] == labels["208v Power"] == "power"
