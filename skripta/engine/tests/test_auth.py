import pytest
from fastapi import FastAPI, Depends
from httpx import ASGITransport, AsyncClient

from lectureai_engine.auth import verify_internal_secret
from lectureai_engine import config


@pytest.fixture(autouse=True)
def fixed_secret(monkeypatch):
    monkeypatch.setattr(config.settings, "internal_shared_secret", "test-secret")


def _protected_app() -> FastAPI:
    app = FastAPI()

    @app.get("/protected", dependencies=[Depends(verify_internal_secret)])
    async def protected() -> dict:
        return {"ok": True}

    return app


async def test_rejects_a_request_with_no_secret_header():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected")
    assert response.status_code == 401


async def test_rejects_a_request_with_the_wrong_secret():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected", headers={"X-Internal-Secret": "wrong"})
    assert response.status_code == 401


async def test_accepts_a_request_with_the_correct_secret():
    app = _protected_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/protected", headers={"X-Internal-Secret": "test-secret"})
    assert response.status_code == 200
    assert response.json() == {"ok": True}
