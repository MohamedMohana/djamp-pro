import pytest


@pytest.fixture(autouse=True)
def _own_data_directory(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep every test away from the data of a DJAMP PRO that is installed on this machine."""
    monkeypatch.setenv("DJAMP_HOME", str(tmp_path_factory.mktemp("djamp-home")))
