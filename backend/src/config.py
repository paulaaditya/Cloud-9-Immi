import os
import pathlib
from functools import lru_cache
from typing import Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    PROJECT_NAME: str = "C9 Oracle VALORANT Assistant Coach"
    API_PORT: int = 8000
    API_HOST: str = "127.0.0.1"

    # Base directory of backend (c9-oracle/backend)
    BASE_DIR: pathlib.Path = pathlib.Path(__file__).resolve().parent.parent
    # Project root (c9-oracle)
    PROJECT_ROOT: pathlib.Path = pathlib.Path(__file__).resolve().parent.parent.parent
    # Default GRID data dir sibling to c9-oracle (c9 Hackathon/stl-hackathon-2026-grid-starter);
    # used by Scout and the GRID 2D replay.
    DEFAULT_DATA_DIR: pathlib.Path = (
        pathlib.Path(__file__).resolve().parent.parent.parent.parent
        / "stl-hackathon-2026-grid-starter"
    )

    STL_DATA_DIR: Optional[str] = None

    # VLR API configuration (used by the VLR-based post-match coach)
    VLR_API_BASE_URL: str = "https://vlrggapi.vercel.app"
    VLR_CACHE_TTL: int = 300

    # Optional AI wording layer for the timeout advisor. Leave empty to run fully offline.
    GEMINI_API_KEY: Optional[str] = None
    GEMINI_MODEL: str = "gemini-2.5-pro"

    @property
    def DATA_DIR(self) -> pathlib.Path:
        raw = self.STL_DATA_DIR or os.environ.get("STL_DATA_DIR")
        if raw:
            p = pathlib.Path(raw)
            if p.is_absolute():
                return p
            p_from_root = (self.PROJECT_ROOT / p).resolve()
            if p_from_root.exists():
                return p_from_root
            p_from_cwd = (pathlib.Path.cwd() / p).resolve()
            if p_from_cwd.exists():
                return p_from_cwd
            return p_from_root
        return self.DEFAULT_DATA_DIR

    @property
    def VAL_DIR(self) -> pathlib.Path:
        return self.DATA_DIR / "val"

    @property
    def SUPPLEMENT_DIR(self) -> pathlib.Path:
        return self.DATA_DIR / "val-ability-supplements"

    @property
    def META_DIR(self) -> pathlib.Path:
        return self.DATA_DIR / "meta"

    # Local model backend for the timeout advisor wording and match analyst.
    # Supported values: "ollama" (fast CUDA GGUF via Ollama HTTP API) or "transformers" (in-process bnb 4-bit/8-bit).
    LOCAL_MODEL_BACKEND: str = "transformers"
    LOCAL_OLLAMA_URL: str = "http://localhost:11434"
    LOCAL_OLLAMA_MODEL: Optional[str] = "qwen3.5:9b"
    LOCAL_OLLAMA_TIMEOUT: float = 120.0
    LOCAL_OLLAMA_KEEP_ALIVE: str = "30m"
    LOCAL_OLLAMA_THINK: bool = False
    LOCAL_TEMPERATURE: float = 0.0

    # Local transformers model path or Hub repo id (used when LOCAL_MODEL_BACKEND="transformers").
    # Leave empty to run offline without loading weights.
    LOCAL_MODEL_PATH: Optional[str] = None
    LOCAL_MODEL_COMPRESSION: Optional[str] = "4bit"  # "4bit", "8bit" or empty/none for unquantized
    LOCAL_SHARDS_PATH: Optional[str] = None  # legacy AirLLM setting kept for .env compatibility
    LOCAL_MAX_NEW_TOKENS: int = 160

    # Lightweight VCT analyst transcript RAG (zero-VRAM BM25 over curated/ingested principles).
    ENABLE_TACTICAL_RAG: bool = True
    TACTICAL_RAG_KB_PATH: str = "backend/data/vct_analyst_kb_distilled.jsonl"
    TACTICAL_RAG_TOP_K: int = 2


@lru_cache()
def get_settings() -> Settings:
    return Settings()
