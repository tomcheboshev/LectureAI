from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="ENGINE_")

    internal_shared_secret: str = "dev-secret-change-me"
    host: str = "0.0.0.0"
    port: int = 8000


settings = Settings()
