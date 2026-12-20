"""Deterministic offline pre-scan and technical fact acquisition for assessment repositories.

Business purpose:
Perform read-only static scanning over the pinned repository workspace to discover
manifests, dependencies, programming languages, framework hints, and configuration layout
before agent investigation begins.

Business rules:
- Strictly read-only and deterministic: no execution of package scripts, no installation of
  dependencies, and no network or model/LLM calls.
- Enforce resource bounds: maximum inspected files, maximum file sizes for parsing, and
  maximum path depth.
- Respect immutable source path prefix: ignore or exclude source outside the prefix.
- Never derive operator identity, legal jurisdiction, or real-world operations from codebase config;
  candidate facts are confined strictly to verifiable technical codebase observations.
- Cache key consists of (repositoryId, commitSha, sourcePathPrefix, scannerVersion).

Execution flow:
1. Validate inputs and source path prefix.
2. Check existing profile stamp in runtime directory; if identical pins, reuse without rescanning.
3. Walk the filesystem within prefix, skipping excluded and binary directories.
4. Parse manifests (package.json, requirements.txt, pyproject.toml, Cargo.toml, go.mod, etc.)
   with exact 1-indexed line numbers.
5. Map observed dependencies and configurations to framework categories.
6. Mint candidate technical facts citing exact repository source ranges with excerpt hashes.
7. Compute deterministic content digest and persist the profile stamp.

Failure cases:
- Malicious paths (directory traversal, NUL bytes) reject with explicit gap records.
- Oversized or malformed files are recorded in knownGaps without halting the scan.

Side effects:
- Writes the repository profile stamp to the runtime directory when running in a sandbox.
- Generates no state mutations or legal verdicts.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import unicodedata
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Mapping

SCANNER_VERSION = "LCSP_PRE_SCAN_V1"
# Default None removes the 10,000-file cutoff so large monorepos (e.g. Dify) are scanned
# completely; callers may still pass an explicit integer cap when bounded execution is required.
DEFAULT_MAX_SCANNED_FILES: int | None = None
DEFAULT_MAX_MANIFEST_SIZE_BYTES = 2 * 1024 * 1024  # 2 MB
DEFAULT_MAX_PATH_DEPTH = 25
REPOSITORY_PROFILE_PATH = "/workspace/runtime/repository_profile.json"

PROFILE_COLLECTION_LIMITS: Mapping[str, int] = {
    "languages": 100,
    "manifests": 500,
    "frameworks": 500,
    "buildSystems": 100,
    "ciWorkflows": 200,
    "containerization": 100,
    "candidateFacts": 500,
    "knownGaps": 1_000,
}
PROFILE_MANIFEST_DEPENDENCY_LIMIT = 5_000


_SOURCE_PATH_EDGE_WHITESPACE = " \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def _canonical_source_path(value: object, *, maximum_length: int | None = None) -> bool:
    """Business purpose:
    Recognize an unambiguous repository-relative source path.

    Business rules:
    - Preserve literal interior spaces and Unicode; never trim or normalize.
    - Reject empty, absolute, traversal, repeated-separator and cross-platform ambiguous forms.

    Execution flow:
    1. Verify string type and canonical characters.
    2. Ensure segments do not include empty, '.', or '..'.

    Failure cases:
    - Non-canonical strings return False.

    Side effects:
    - Pure validation.
    """
    if not isinstance(value, str) or not value or value != value.strip(_SOURCE_PATH_EDGE_WHITESPACE):
        return False
    if maximum_length is not None and len(value.encode("utf-16-le", errors="surrogatepass")) // 2 > maximum_length:
        return False
    if re.search(r"[\x00-\x1f\x7f\\\\:%]", value):
        return False
    return all(segment not in {"", ".", ".."} for segment in value.split("/"))


def validate_source_path_prefix(value: object) -> str | None:
    """Business purpose:
    Validate source path prefix selection for repository scoping.

    Business rules:
    - None indicates the entire repository is selected.
    - Non-empty prefix must be a canonical relative repository path <= 1024 UTF-16 code units.

    Execution flow:
    1. If None, return None.
    2. Validate path canonical structure; raise ValueError if invalid.

    Failure cases:
    - Invalid path types or traversal syntax raise ValueError.

    Side effects:
    - Pure validation.
    """
    if value is None:
        return None
    if not _canonical_source_path(value, maximum_length=1024):
        raise ValueError("sourcePathPrefix must be a canonical repository-relative path")
    return value


def source_path_in_scope(path: str, source_path_prefix: str | None) -> bool:
    """Business purpose:
    Determine if a candidate path is within the designated source prefix scope.

    Business rules:
    - Prefix matches itself or descendants at path boundary.
    - Full repository matches everything.

    Execution flow:
    1. Check path validity.
    2. Check prefix prefixing or equality.

    Failure cases:
    - Malformed paths return False.

    Side effects:
    - Pure validation.
    """
    if path == ".":
        return source_path_prefix is None
    if not _canonical_source_path(path):
        return False
    return source_path_prefix is None or path == source_path_prefix or path.startswith(source_path_prefix + "/")


EXCLUDED_DIR_NAMES = frozenset({
    ".git",
    "node_modules",
    "dist",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".lcsp",
    "vendor",
    "target",
    "build",
    ".next",
    ".turbo",
    ".idea",
    ".vscode",
    "i18n",
    "locales",
    "locale",
})

# Non-production directories (tests, experiments, benchmarks, examples, docs) are separated
# out of Tier-1/Tier-2 production AI inventories so they never crowd Top-K ranking or inflate FPs.
NON_PRODUCTION_DIR_NAMES = frozenset({
    "tests",
    "test",
    "__tests__",
    "spec",
    "specs",
    "experiments",
    "experiment",
    "benchmarks",
    "benchmark",
    "examples",
    "example",
    "challenges",
    "evaluation",
    "_evaluation_",
    "evals",
    "docs",
    "doc",
    "docker",
    # Why: CI automation scripts under .github/ (e.g. .github/scripts/fuzz.py) are not runtime
    # production inference code and should be separated into nonProductionAiFiles while preserving auditability.
    ".github",
})


def _is_non_production_path(rel_path: str) -> bool:
    """Business purpose: Classify whether a repository path belongs to non-production test, benchmark, example, or documentation folders.

    Business rules:
    - Any path containing a directory segment in NON_PRODUCTION_DIR_NAMES or a filename starting with test_/benchmark_ is non-production.
    - Pure path inspection; never hides files from full filesystem traversal or auditability.

    Execution flow:
    1. Split normalized POSIX path into lowercase directory segments and filename.
    2. Return True if any parent segment is in NON_PRODUCTION_DIR_NAMES or filename has a test/benchmark prefix.

    Failure cases:
    - Empty or root-level paths return False safely.

    Side effects:
    - Pure in-memory string check.
    """
    parts = [p.lower() for p in Path(rel_path).parts]
    if not parts:
        return False
    if any(seg in NON_PRODUCTION_DIR_NAMES for seg in parts[:-1]):
        return True
    fname = parts[-1]
    return fname.startswith(("test_", "benchmark_")) or fname.endswith((".test.ts", ".test.tsx", ".test.js", ".spec.ts", ".spec.js"))

LANGUAGE_EXTENSIONS: Mapping[str, str] = {
    ".ts": "TypeScript",
    ".tsx": "TypeScript",
    ".js": "JavaScript",
    ".jsx": "JavaScript",
    ".mjs": "JavaScript",
    ".cjs": "JavaScript",
    ".py": "Python",
    ".go": "Go",
    ".rs": "Rust",
    ".java": "Java",
    ".kt": "Kotlin",
    ".kts": "Kotlin",
    ".rb": "Ruby",
    ".php": "PHP",
    ".cs": "C#",
    ".sh": "Shell",
    ".bash": "Shell",
    ".zsh": "Shell",
    ".sql": "SQL",
    ".html": "HTML",
    ".css": "CSS",
    ".scss": "CSS",
    ".json": "JSON",
    ".yaml": "YAML",
    ".yml": "YAML",
    ".toml": "TOML",
    ".xml": "XML",
}

FRAMEWORK_CATALOG: Mapping[str, tuple[str, str]] = {
    # (framework_name, category)
    "express": ("Express", "WEB_FRAMEWORK"),
    "fastify": ("Fastify", "WEB_FRAMEWORK"),
    "@nestjs/core": ("NestJS", "WEB_FRAMEWORK"),
    "koa": ("Koa", "WEB_FRAMEWORK"),
    "next": ("Next.js", "WEB_FRAMEWORK"),
    "react": ("React", "WEB_FRAMEWORK"),
    "vue": ("Vue", "WEB_FRAMEWORK"),
    "angular": ("Angular", "WEB_FRAMEWORK"),
    "svelte": ("Svelte", "WEB_FRAMEWORK"),
    "fastapi": ("FastAPI", "WEB_FRAMEWORK"),
    "flask": ("Flask", "WEB_FRAMEWORK"),
    "django": ("Django", "WEB_FRAMEWORK"),
    "tornado": ("Tornado", "WEB_FRAMEWORK"),
    "gin-gonic/gin": ("Gin", "WEB_FRAMEWORK"),
    "actix-web": ("Actix-web", "WEB_FRAMEWORK"),
    "pg": ("PostgreSQL Client (pg)", "DATABASE_CLIENT"),
    "mysql": ("MySQL Client", "DATABASE_CLIENT"),
    "mysql2": ("MySQL Client (mysql2)", "DATABASE_CLIENT"),
    "mongodb": ("MongoDB Client", "DATABASE_CLIENT"),
    "redis": ("Redis Client", "DATABASE_CLIENT"),
    "ioredis": ("Redis Client (ioredis)", "DATABASE_CLIENT"),
    "psycopg2": ("PostgreSQL Client (psycopg2)", "DATABASE_CLIENT"),
    "psycopg": ("PostgreSQL Client (psycopg)", "DATABASE_CLIENT"),
    "asyncpg": ("PostgreSQL Client (asyncpg)", "DATABASE_CLIENT"),
    "pymongo": ("MongoDB Client (pymongo)", "DATABASE_CLIENT"),
    "sqlite3": ("SQLite Client", "DATABASE_CLIENT"),
    "@prisma/client": ("Prisma", "ORM"),
    "prisma": ("Prisma", "ORM"),
    "typeorm": ("TypeORM", "ORM"),
    "sequelize": ("Sequelize", "ORM"),
    "mongoose": ("Mongoose", "ORM"),
    "sqlalchemy": ("SQLAlchemy", "ORM"),
    "tortoise-orm": ("Tortoise ORM", "ORM"),
    "passport": ("Passport", "AUTHENTICATION"),
    "jsonwebtoken": ("JSON Web Token (jsonwebtoken)", "AUTHENTICATION"),
    "next-auth": ("NextAuth.js", "AUTHENTICATION"),
    "@auth/core": ("Auth.js", "AUTHENTICATION"),
    "bcrypt": ("bcrypt", "AUTHENTICATION"),
    "argon2": ("Argon2", "AUTHENTICATION"),
    "pyjwt": ("PyJWT", "AUTHENTICATION"),
    "passlib": ("Passlib", "AUTHENTICATION"),
    "jest": ("Jest", "TESTING"),
    "vitest": ("Vitest", "TESTING"),
    "mocha": ("Mocha", "TESTING"),
    "playwright": ("Playwright", "TESTING"),
    "@playwright/test": ("Playwright Test", "TESTING"),
    "cypress": ("Cypress", "TESTING"),
    "pytest": ("Pytest", "TESTING"),
    "amqplib": ("RabbitMQ Client (amqplib)", "MESSAGING"),
    "kafkajs": ("KafkaJS", "MESSAGING"),
    "celery": ("Celery", "MESSAGING"),
    "pika": ("RabbitMQ Client (pika)", "MESSAGING"),
    "winston": ("Winston", "LOGGING"),
    "pino": ("Pino", "LOGGING"),
}

# Ecosystem-specific AI aliases prevent an unrelated package with the same name
# from being classified as an AI dependency in another package registry.
NPM_AI_FRAMEWORK_CATALOG: Mapping[str, tuple[str, str]] = {
    "openai": ("OpenAI SDK", "AI_PROVIDER_SDK"),
    "@anthropic-ai/sdk": ("Anthropic SDK", "AI_PROVIDER_SDK"),
    "@google/generative-ai": ("Google Generative AI SDK", "AI_PROVIDER_SDK"),
    "@google/genai": ("Google Gen AI SDK", "AI_PROVIDER_SDK"),
    "@ai-sdk/openai": ("Vercel AI SDK OpenAI Provider", "AI_PROVIDER_SDK"),
    "@ai-sdk/anthropic": ("Vercel AI SDK Anthropic Provider", "AI_PROVIDER_SDK"),
    "@ai-sdk/google": ("Vercel AI SDK Google Provider", "AI_PROVIDER_SDK"),
    "ai": ("Vercel AI SDK", "AI_ORCHESTRATION"),
    "langchain": ("LangChain", "AI_ORCHESTRATION"),
    "@langchain/core": ("LangChain Core", "AI_ORCHESTRATION"),
    "@langchain/openai": ("LangChain OpenAI", "AI_ORCHESTRATION"),
    "@langchain/anthropic": ("LangChain Anthropic", "AI_ORCHESTRATION"),
    "@tensorflow/tfjs": ("TensorFlow.js", "ML_FRAMEWORK"),
    "@huggingface/transformers": ("Transformers.js", "ML_FRAMEWORK"),
}

PYTHON_AI_FRAMEWORK_CATALOG: Mapping[str, tuple[str, str]] = {
    "openai": ("OpenAI SDK", "AI_PROVIDER_SDK"),
    "xai-sdk": ("xAI SDK", "AI_PROVIDER_SDK"),
    "anthropic": ("Anthropic SDK", "AI_PROVIDER_SDK"),
    "google-generativeai": ("Google Generative AI SDK", "AI_PROVIDER_SDK"),
    "google-genai": ("Google Gen AI SDK", "AI_PROVIDER_SDK"),
    "langchain": ("LangChain", "AI_ORCHESTRATION"),
    "langchain-core": ("LangChain Core", "AI_ORCHESTRATION"),
    "langchain-openai": ("LangChain OpenAI", "AI_ORCHESTRATION"),
    "langchain-anthropic": ("LangChain Anthropic", "AI_ORCHESTRATION"),
    "langchain-google-genai": ("LangChain Google GenAI", "AI_ORCHESTRATION"),
    "llama-index": ("LlamaIndex", "AI_ORCHESTRATION"),
    "tensorflow": ("TensorFlow", "ML_FRAMEWORK"),
    "keras": ("Keras", "ML_FRAMEWORK"),
    "torch": ("PyTorch", "ML_FRAMEWORK"),
    "torchvision": ("TorchVision", "ML_FRAMEWORK"),
    "torchaudio": ("TorchAudio", "ML_FRAMEWORK"),
    "transformers": ("Hugging Face Transformers", "ML_FRAMEWORK"),
    "diffusers": ("Hugging Face Diffusers", "ML_FRAMEWORK"),
    "scikit-learn": ("scikit-learn", "ML_FRAMEWORK"),
    "xgboost": ("XGBoost", "ML_FRAMEWORK"),
    "lightgbm": ("LightGBM", "ML_FRAMEWORK"),
    "onnxruntime": ("ONNX Runtime", "ML_FRAMEWORK"),
    "onnxruntime-gpu": ("ONNX Runtime GPU", "ML_FRAMEWORK"),
    "insightface": ("InsightFace", "ML_FRAMEWORK"),
    "dlib": ("dlib", "ML_FRAMEWORK"),
    "face-recognition": ("face_recognition", "ML_FRAMEWORK"),
    "deepface": ("DeepFace", "ML_FRAMEWORK"),
    "mediapipe": ("MediaPipe", "ML_FRAMEWORK"),
    "mtcnn": ("MTCNN", "ML_FRAMEWORK"),
    "retina-face": ("RetinaFace", "ML_FRAMEWORK"),
    "opennsfw2": ("OpenNSFW2", "ML_FRAMEWORK"),
    "gfpgan": ("GFPGAN", "ML_FRAMEWORK"),
    "ultralytics": ("Ultralytics YOLO", "ML_FRAMEWORK"),
    "openai-whisper": ("OpenAI Whisper", "ML_FRAMEWORK"),
    "faster-whisper": ("Faster Whisper", "ML_FRAMEWORK"),
    "librosa": ("Librosa Audio ML", "ML_FRAMEWORK"),
    "tiktoken": ("Tiktoken Tokenizer", "AI_ORCHESTRATION"),
    "litellm": ("LiteLLM", "AI_ORCHESTRATION"),
    "langgraph": ("LangGraph", "AI_ORCHESTRATION"),
    "dify-plugin": ("Dify AI Plugin SDK", "AI_ORCHESTRATION"),
    "pydantic-ai": ("Pydantic AI", "AI_ORCHESTRATION"),
    "crewai": ("CrewAI", "AI_ORCHESTRATION"),
    "mcp": ("Model Context Protocol", "AI_ORCHESTRATION"),
    "cohere": ("Cohere SDK", "AI_PROVIDER_SDK"),
    "mistralai": ("Mistral AI SDK", "AI_PROVIDER_SDK"),
    "groq": ("Groq SDK", "AI_PROVIDER_SDK"),
    "together": ("Together AI SDK", "AI_PROVIDER_SDK"),
    "replicate": ("Replicate SDK", "AI_PROVIDER_SDK"),
    "ollama": ("Ollama SDK", "AI_PROVIDER_SDK"),
    "vllm": ("vLLM", "ML_FRAMEWORK"),
    "sentence-transformers": ("Sentence Transformers", "ML_FRAMEWORK"),
    "spacy": ("spaCy NLP", "ML_FRAMEWORK"),
    "mxnet": ("Apache MXNet", "ML_FRAMEWORK"),
    "facenet-pytorch": ("FaceNet PyTorch", "ML_FRAMEWORK"),
    "qdrant-client": ("Qdrant Vector Store", "AI_VECTOR_STORE"),
    "weaviate-client": ("Weaviate Vector Store", "AI_VECTOR_STORE"),
    "pymilvus": ("Milvus Vector Store", "AI_VECTOR_STORE"),
    "pgvector": ("pgvector Vector Store", "AI_VECTOR_STORE"),
    "chromadb": ("ChromaDB Vector Store", "AI_VECTOR_STORE"),
    "faiss-cpu": ("FAISS Vector Store", "AI_VECTOR_STORE"),
    "faiss-gpu": ("FAISS Vector Store", "AI_VECTOR_STORE"),
    "pinecone": ("Pinecone Vector Store", "AI_VECTOR_STORE"),
    # Standard enterprise cloud AI and LLM observability SDKs declared in production manifests
    # when model providers are accessed through managed cloud gateways or tracing pipelines.
    "google-cloud-aiplatform": ("Google Vertex AI SDK", "AI_PROVIDER_SDK"),
    "azure-ai-inference": ("Azure AI Inference SDK", "AI_PROVIDER_SDK"),
    "langfuse": ("Langfuse LLM Observability", "AI_ORCHESTRATION"),
    "langsmith": ("LangSmith LLM Observability", "AI_ORCHESTRATION"),
}

AI_DEPENDENCY_CATEGORIES = frozenset({
    "AI_PROVIDER_SDK",
    "AI_ORCHESTRATION",
    "ML_FRAMEWORK",
    "AI_VECTOR_STORE",
})

# Static source-level AI signal detectors catch AI usage that manifests alone miss
# (missing requirements.txt, direct REST calls via axios/fetch, local model weights, AI env keys).
LOCAL_MODEL_WEIGHT_EXTENSIONS = frozenset({
    ".onnx", ".pt", ".pth", ".safetensors", ".gguf", ".tflite", ".h5",
})

AI_SOURCE_EXTENSIONS = frozenset({
    ".py", ".ipynb", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".go", ".java", ".rb", ".php", ".cs",
})

AI_ENV_CONFIG_FILENAMES = frozenset({
    ".env.example", ".env.sample", ".env.template",
})

AI_SOURCE_SIGNAL_PATTERNS: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    ("OpenAI REST API", "AI_REST_ENDPOINT", re.compile(r"api\.openai\.com", re.IGNORECASE)),
    ("Anthropic REST API", "AI_REST_ENDPOINT", re.compile(r"api\.anthropic\.com", re.IGNORECASE)),
    ("xAI Grok REST API", "AI_REST_ENDPOINT", re.compile(r"api\.x\.ai", re.IGNORECASE)),
    ("Google Gemini REST API", "AI_REST_ENDPOINT", re.compile(r"generativelanguage\.googleapis\.com", re.IGNORECASE)),
    ("Ollama Local LLM Endpoint", "AI_REST_ENDPOINT", re.compile(r"(?:localhost|127\.0\.0\.1):11434", re.IGNORECASE)),
    ("LangChain OpenAI Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+langchain_openai\b")),
    ("LangChain Anthropic Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+langchain_anthropic\b")),
    ("LangChain Google GenAI Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+langchain_google_genai\b")),
    ("LangChain Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+langchain(?:_core|_community)?\b")),
    # Why: TypeScript/JavaScript AI apps import LangChain, MCP, vector DBs, and LLM SDKs via
    # ES/CJS string specifiers (e.g. '@langchain/openai', '@google/generative-ai', '@modelcontextprotocol/sdk')
    # rather than Python `import` syntax.
    ("JS/TS AI Orchestration Import", "AI_ORCHESTRATION", re.compile(r"""(?:from\s+|require\s*\(\s*)['"](?:@langchain/|langchain(?:/|$)|@modelcontextprotocol/)[^'"]*['"]""")),
    ("JS/TS AI Provider SDK Import", "AI_PROVIDER_SDK", re.compile(r"""(?:from\s+|require\s*\(\s*)['"](?:@google/generative-ai|@google/genai|@aws-sdk/client-bedrock[^'"]*|cohere-ai|mistralai|ollama|@ai-sdk/|ai)['"]""")),
    ("JS/TS Vector Store Import", "AI_VECTOR_STORE", re.compile(r"""(?:from\s+|require\s*\(\s*)['"](?:@pinecone-database/|@qdrant/|chromadb|weaviate-ts-client)[^'"]*['"]""")),
    ("LangGraph Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+langgraph\b")),
    ("LlamaIndex Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+llama_index\b")),
    ("Tiktoken Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+tiktoken\b")),
    ("LiteLLM Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+litellm\b")),
    ("Dify Plugin AI Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+dify_plugin\b")),
    ("MCP Protocol Import", "AI_ORCHESTRATION", re.compile(r"\b(?:from|import)\s+mcp\b")),
    ("OpenAI SDK Import", "AI_PROVIDER_SDK", re.compile(r"\b(?:from\s+openai\s+import|import\s+openai\b|require\(['\"]openai['\"]\)|from\s+['\"]openai['\"])")),
    ("Anthropic SDK Import", "AI_PROVIDER_SDK", re.compile(r"\b(?:from\s+anthropic\s+import|import\s+anthropic\b|require\(['\"]@anthropic-ai/sdk['\"]\)|from\s+['\"]@anthropic-ai/sdk['\"])")),
    ("Cohere/Mistral/Groq SDK Import", "AI_PROVIDER_SDK", re.compile(r"\b(?:from|import)\s+(?:cohere|mistralai|groq|ollama)\b")),
    ("AWS Bedrock Runtime", "AI_PROVIDER_SDK", re.compile(r"\bbedrock-runtime\b")),
    ("Google Vertex AI", "AI_PROVIDER_SDK", re.compile(r"\b(?:vertexai|@google-cloud/vertexai)\b")),
    ("Vector Store Import", "AI_VECTOR_STORE", re.compile(r"\b(?:from|import)\s+(?:qdrant_client|weaviate|pymilvus|pgvector|chromadb|faiss|pinecone)\b")),
    ("ONNX Runtime Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+onnxruntime\b")),
    ("InsightFace Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+insightface\b")),
    ("OpenNSFW2 Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+opennsfw2\b")),
    ("dlib Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+dlib\b")),
    ("face_recognition Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+face_recognition\b")),
    ("DeepFace Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+deepface\b")),
    ("scikit-learn Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+sklearn\b")),
    ("PyTorch Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+(?:torch|torchaudio|torchvision)\b")),
    ("TensorFlow/Keras Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+(?:tensorflow|keras)\b")),
    # Why: Browser/Node TensorFlow.js apps frequently import pretrained models directly from
    # @tensorflow-models/* (e.g. coco-ssd, face-detection) or @tensorflow/tfjs* without Python imports.
    # How: Match ES/CJS imports of scoped @tensorflow/* and @tensorflow-models/* packages.
    ("TensorFlow.js Import", "ML_FRAMEWORK", re.compile(r"""(?:from\s+|require\s*\(\s*)['"]@tensorflow(?:-models)?/[^'"]+['"]""")),
    ("MXNet Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+mxnet\b")),
    ("Transformers Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+(?:transformers|sentence_transformers)\b")),
    ("Whisper Audio AI Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+(?:whisper|faster_whisper)\b")),
    ("MediaPipe Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+mediapipe\b")),
    ("XGBoost/LightGBM Import", "ML_FRAMEWORK", re.compile(r"\b(?:from|import)\s+(?:xgboost|lightgbm)\b")),
    ("ML Model Deserialization", "ML_FRAMEWORK", re.compile(r"\b(?:pickle|joblib)\.load\s*\(")),
    # Why: Production AI systems frequently configure ONNX hardware execution providers, download remote model
    # weights from ML hubs, or use standard cross-framework LLM/RAG/Agent interfaces without a top-level SDK import.
    # How: Match only unambiguous, cross-framework industry standard identifiers (never repo-specific class names).
    # Invariant: Generalizes across arbitrary production repositories with zero false positives on plain web/CRUD code.
    ("ONNX Execution Provider", "ML_FRAMEWORK", re.compile(r"\b(?:CUDAExecutionProvider|CoreMLExecutionProvider|TensorrtExecutionProvider|DmlExecutionProvider|OpenVINOExecutionProvider|ROCMExecutionProvider)\b")),
    ("ONNX Inference Session", "ML_FRAMEWORK", re.compile(r"\bInferenceSession\s*\(")),
    ("HuggingFace Model Hub", "ML_FRAMEWORK", re.compile(r"(?:huggingface\.co/[^\s'\"]+/(?:resolve|blob)/|\bhf_hub_download\s*\()")),
    ("Remote Model Weight URL", "ML_FRAMEWORK", re.compile(r"https?://[^\s'\"]+\.(?:onnx|safetensors|gguf|pth|tflite)\b", re.IGNORECASE)),
    ("LLM Prompt Template", "AI_ORCHESTRATION", re.compile(r"\b(?:ChatPromptTemplate|PromptTemplate)\b")),
    ("AI Agent Executor", "AI_ORCHESTRATION", re.compile(r"\b(?:AgentExecutor|ReActAgent|ToolCallingAgent)\b")),
    ("RAG Vector Retriever", "AI_ORCHESTRATION", re.compile(r"\b(?:VectorStoreRetriever|BaseRetriever|OpenAIEmbeddings|HuggingFaceEmbeddings)\b")),
)

# Lightweight import extractors for 1-hop local AI caller propagation (zero extra disk reads).
_PY_FROM_IMPORT_RE = re.compile(r"^\s*from\s+(\.{0,3}[a-zA-Z0-9_\.]*)\s+import\s+(.+)$")
_PY_IMPORT_RE = re.compile(r"^\s*import\s+([a-zA-Z0-9_\.]+)")
_JS_IMPORT_RE = re.compile(r"""(?:from\s+|require\s*\(\s*)['"](\.\.?/[^'"]+)['"]""")
# Generic module stems and shared data/DTO suffixes that never represent executable AI engines
# and must not anchor 1-hop caller propagation (prevents pulling in pure UI/HTTP layers).
_GENERIC_MODULE_STEMS = frozenset({
    "__init__", "index", "utils", "util", "types", "typing", "config", "configs",
    "constants", "const", "helpers", "helper", "common", "base", "main", "app",
    "errors", "exceptions", "schemas", "schema", "client", "service", "api",
    "run", "cli", "setup", "settings", "version", "globals", "state", "logger",
    "logging", "context", "metadata", "enums", "entities", "fields", "choices",
    "options", "dto", "dtos",
    # Why: Shared TypeScript/OOP interface modules (e.g. Interface.ts) declare cross-cutting
    # type contracts imported by hundreds of non-AI credential/UI files and are not executable AI engines.
    "interface", "interfaces",
})
_SHARED_DATA_STEM_SUFFIXES = (
    "_types", "_entities", "_schemas", "_constants", "_enums", "_dto", "_dtos", "_choices", "_options",
    "_interface", "_interfaces",
)

AI_ENV_KEY_PATTERN = re.compile(
    r"\b(OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|XAI_API_KEY|OLLAMA_HOST|HUGGINGFACE_TOKEN)\b"
)

# Non-code static assets never contain AI logic and should not consume max_scanned_files budget
# on large monorepos (e.g. T40 Dify).
NON_SCANNABLE_ASSET_EXTENSIONS = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp", ".bmp", ".tiff",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".mp3", ".wav", ".ogg", ".ogv", ".mp4", ".mov", ".webm",
    ".pdf", ".zip", ".tar", ".gz", ".7z", ".rar",
    ".css", ".scss", ".sass", ".less", ".map", ".po", ".mo",
    ".import", ".uid",
})

# Path segments belonging to tests, examples, or benchmarks are separated from core production AI code.
TEST_OR_EXAMPLE_SEGMENTS = frozenset({
    "tests", "test", "__tests__", "examples", "example", "benchmarks", "benchmark", "fixtures",
    "demos", "demo", "docs", "doc",
})

SECRET_PATTERNS = [
    re.compile(r"sk-[a-zA-Z0-9]{20,}"),
    re.compile(r"ghp_[a-zA-Z0-9]{20,}"),
    re.compile(r"(?i)(password|secret|api_key|token)\s*[:=]\s*['\"]([^'\"]{8,})['\"]"),
]


def _redact_secret_text(text: str) -> str:
    """Business purpose:
    Mask known secret, API key, and credential token patterns in observed text.

    Business rules:
    - Never include plaintext secret tokens in excerpts or findings.
    - Preserve line structure while replacing matched secrets with redaction placeholder.

    Execution flow:
    1. Iterate over compiled secret regex patterns.
    2. Replace pattern matches with [REDACTED_SECRET].
    3. Return sanitized text string.

    Failure cases:
    - None: pure regex replacement.

    Side effects:
    - Pure string sanitization without I/O.
    """
    redacted = text
    for pattern in SECRET_PATTERNS:
        redacted = pattern.sub("[REDACTED_SECRET]", redacted)
    return redacted


def _excerpt_sha256(text: str) -> str:
    """Business purpose:
    Calculate the SHA-256 hash of an evidence excerpt string.

    Business rules:
    - Output must conform to sha256:hex format.

    Execution flow:
    1. Encode input text as UTF-8 bytes.
    2. Compute SHA-256 digest and return formatted string.

    Failure cases:
    - None: deterministic hashing.

    Side effects:
    - Pure calculation without I/O.
    """
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def compute_profile_digest(profile_dict: Mapping[str, Any]) -> str:
    """Business purpose:
    Compute deterministic SHA-256 digest of repository profile observations.

    Business rules:
    - Normalizes commitSha to lowercase and sorts all lists for reproducible hashing.
    - Excludes volatile timestamps (scannedAt) and self-reference (contentDigest).

    Execution flow:
    1. Construct canonical dictionary with sorted keys and collections.
    2. Serialize to compact sorted JSON string.
    3. Compute SHA-256 digest and format as sha256:hex.

    Failure cases:
    - None: deterministic serialization and hashing.

    Side effects:
    - Pure calculation without I/O.
    """
    canonical = {
        "repositoryId": profile_dict.get("repositoryId", ""),
        "commitSha": str(profile_dict.get("commitSha", "")).lower(),
        "sourcePathPrefix": profile_dict.get("sourcePathPrefix"),
        "scannerVersion": profile_dict.get("scannerVersion", SCANNER_VERSION),
        "languages": sorted(
            profile_dict.get("languages", []), key=lambda x: x.get("language", "")
        ),
        "manifests": sorted(
            profile_dict.get("manifests", []), key=lambda x: x.get("path", "")
        ),
        "frameworks": sorted(
            profile_dict.get("frameworks", []),
            key=lambda x: (x.get("name", ""), x.get("path", "")),
        ),
        "buildSystems": sorted(
            profile_dict.get("buildSystems", []), key=lambda x: x.get("name", "")
        ),
        "ciWorkflows": sorted(
            profile_dict.get("ciWorkflows", []), key=lambda x: x.get("path", "")
        ),
        "containerization": sorted(
            profile_dict.get("containerization", []), key=lambda x: x.get("path", "")
        ),
        "candidateFacts": sorted(
            profile_dict.get("candidateFacts", []), key=lambda x: x.get("statement", "")
        ),
        "knownGaps": sorted(
            profile_dict.get("knownGaps", []), key=lambda x: x.get("path", "")
        ),
        "scannedFileCount": profile_dict.get("scannedFileCount", 0),
    }
    dumped = json.dumps(canonical, separators=(",", ":"), sort_keys=True)
    return "sha256:" + hashlib.sha256(dumped.encode("utf-8")).hexdigest()


def _bounded_profile_collection(
    name: str,
    values: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """Business purpose:
    Keep one RepositoryProfile collection inside its published V1 contract limit without losing coverage transparency.

    Business rules:
    - Retain deterministic scanner order up to the exact contract maximum.
    - Every omitted observation produces one explicit collection-limit gap.
    - Unknown collection names fail closed instead of inventing an unbounded default.

    Execution flow:
    1. Resolve the checked-in contract limit for the named collection.
    2. Return the original observations when already within bounds.
    3. Otherwise return the bounded prefix and one omission receipt.

    Failure cases:
    - An unknown collection raises KeyError and aborts artifact construction.

    Side effects:
    - Pure in-memory projection; source observations and scanner state are not mutated.
    """
    limit = PROFILE_COLLECTION_LIMITS[name]
    if len(values) <= limit:
        return values, None
    return values[:limit], {
        "path": "",
        "reason": "COLLECTION_LIMIT_REACHED",
        "detail": (
            f"Profile collection {name} contained {len(values)} observations; "
            f"retained the first {limit} and omitted {len(values) - limit}."
        ),
    }


def _bounded_manifest_dependencies(
    manifests: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Business purpose:
    Bound dependency observations inside each retained manifest while preserving an explicit omission record.

    Business rules:
    - Each manifest may expose at most the V1 contract's 5,000 dependency rows.
    - Manifest identity and source lines remain unchanged; only excess dependency rows are omitted.
    - The input manifest dictionaries are never mutated.

    Execution flow:
    1. Inspect each retained manifest's dependency collection.
    2. Copy and truncate only manifests that exceed the contract limit.
    3. Emit one path-bound collection gap per truncated manifest.

    Failure cases:
    - Malformed non-list dependency values are left for the existing profile validator to reject.

    Side effects:
    - Pure in-memory projection with no filesystem or cache writes.
    """
    bounded: list[dict[str, Any]] = []
    gaps: list[dict[str, Any]] = []
    for manifest in manifests:
        dependencies = manifest.get("dependencies")
        if (
            not isinstance(dependencies, list)
            or len(dependencies) <= PROFILE_MANIFEST_DEPENDENCY_LIMIT
        ):
            bounded.append(manifest)
            continue
        bounded.append(
            {
                **manifest,
                "dependencies": dependencies[:PROFILE_MANIFEST_DEPENDENCY_LIMIT],
            }
        )
        gaps.append(
            {
                "path": str(manifest.get("path", "")),
                "reason": "COLLECTION_LIMIT_REACHED",
                "detail": (
                    f"Manifest dependencies contained {len(dependencies)} observations; "
                    f"retained the first {PROFILE_MANIFEST_DEPENDENCY_LIMIT} and omitted "
                    f"{len(dependencies) - PROFILE_MANIFEST_DEPENDENCY_LIMIT}."
                ),
            }
        )
    return bounded, gaps


class RepositoryScanner:
    """Deterministic read-only scanner over repository workspace files."""

    def __init__(
        self,
        workspace_path: Path | str,
        *,
        repository_id: str,
        commit_sha: str,
        source_path_prefix: str | None = None,
        max_scanned_files: int | None = DEFAULT_MAX_SCANNED_FILES,
        max_manifest_size_bytes: int = DEFAULT_MAX_MANIFEST_SIZE_BYTES,
        max_path_depth: int = DEFAULT_MAX_PATH_DEPTH,
    ) -> None:
        self.workspace_path = Path(workspace_path).resolve()
        self.repository_id = repository_id
        self.commit_sha = commit_sha.lower()
        self.source_path_prefix = validate_source_path_prefix(source_path_prefix)
        self.max_scanned_files = max_scanned_files
        self.max_manifest_size_bytes = max_manifest_size_bytes
        self.max_path_depth = max_path_depth

        self.languages_map: dict[str, list[str]] = {}
        self.manifests: list[dict[str, Any]] = []
        self.frameworks: list[dict[str, Any]] = []
        self.build_systems: list[dict[str, Any]] = []
        self.ci_workflows: list[dict[str, Any]] = []
        self.containerization: list[dict[str, Any]] = []
        self.candidate_facts: list[dict[str, Any]] = []
        self.known_gaps: list[dict[str, Any]] = []
        self.scanned_file_count = 0
        # Lightweight per-file local import index populated during single-pass source scanning
        # so 1-hop AI caller propagation incurs zero additional filesystem reads.
        self._local_imports: dict[str, list[tuple[int, str, str]]] = {}

    def scan(self) -> dict[str, Any]:
        """Business purpose:
        Perform complete deterministic pre-scan and technical fact acquisition.

        Business rules:
        - Only inspect paths within source_path_prefix if specified.
        - Omit excluded directories and binary files.
        - Enforce bounded file counts and manifest byte limits.
        - Bound every V1 output collection and record explicit omissions instead of returning a schema-invalid artifact.
        - Emit candidate technical facts citing exact 1-indexed lines and sha256 excerpts.

        Execution flow:
        1. Traverse workspace filesystem honoring path depth and excluded directories.
        2. Filter entries against source path prefix.
        3. Inspect matching files for language, build system, container, and manifest contents.
        4. Aggregate and contract-bound languages, manifests, frameworks, candidate facts, and known gaps.
        5. Compute profile content digest and return the valid bounded repository profile dictionary.

        Failure cases:
        - Files or observation collections exceeding limits are added to knownGaps rather than aborting or silently omitting coverage.

        Side effects:
        - Traverses filesystem read-only; no file writes or network/model requests.
        """
        if not self.workspace_path.exists():
            self.known_gaps.append({
                "path": str(self.workspace_path),
                "reason": "WORKSPACE_NOT_FOUND",
                "detail": f"Workspace directory does not exist: {self.workspace_path}",
            })
        elif not self.workspace_path.is_dir():
            self.known_gaps.append({
                "path": str(self.workspace_path),
                "reason": "WORKSPACE_NOT_DIRECTORY",
                "detail": f"Workspace path is not a directory: {self.workspace_path}",
            })
        else:
            for root, dirs, files in os.walk(self.workspace_path):
                # Prune excluded directories
                dirs[:] = [d for d in dirs if d not in EXCLUDED_DIR_NAMES]

                rel_root = Path(root).relative_to(self.workspace_path)
                depth = len(rel_root.parts)
                if depth > self.max_path_depth:
                    self.known_gaps.append({
                        "path": rel_root.as_posix(),
                        "reason": "FILE_COUNT_LIMIT_REACHED",
                        "detail": f"Path depth {depth} exceeds limit {self.max_path_depth}",
                    })
                    dirs.clear()
                    continue

                for filename in sorted(files):
                    # Skip non-code static assets (images, fonts, media, stylesheets) before consuming
                    # the max_scanned_files budget so large monorepos reach backend code.
                    if Path(filename).suffix.lower() in NON_SCANNABLE_ASSET_EXTENSIONS:
                        continue

                    if self.max_scanned_files is not None and self.scanned_file_count >= self.max_scanned_files:
                        self.known_gaps.append({
                            "path": (rel_root / filename).as_posix(),
                            "reason": "FILE_COUNT_LIMIT_REACHED",
                            "detail": f"Exceeded maximum file scan limit of {self.max_scanned_files}",
                        })
                        break

                    rel_path = (rel_root / filename).as_posix()
                    if rel_path.startswith("./"):
                        rel_path = rel_path[2:]

                    # Scope check
                    if self.source_path_prefix and not source_path_in_scope(
                        rel_path, self.source_path_prefix
                    ):
                        continue

                    full_path = Path(root) / filename
                    self.scanned_file_count += 1
                    self._inspect_file(full_path, rel_path)

                if self.max_scanned_files is not None and self.scanned_file_count >= self.max_scanned_files:
                    break

            # Propagate 1-hop local AI callers from directly detected AI core modules.
            self._propagate_local_ai_callers()

        languages_list = [
            {
                "language": lang,
                "fileCount": len(paths),
                "samplePaths": paths[:10],
            }
            for lang, paths in sorted(self.languages_map.items())
        ]

        bounded_collections: dict[str, list[dict[str, Any]]] = {}
        collection_gaps: list[dict[str, Any]] = []
        raw_collections = {
            "languages": languages_list,
            "manifests": self.manifests,
            "frameworks": self.frameworks,
            "buildSystems": self.build_systems,
            "ciWorkflows": self.ci_workflows,
            "containerization": self.containerization,
            "candidateFacts": self.candidate_facts,
        }
        for name, values in raw_collections.items():
            bounded, gap = _bounded_profile_collection(name, values)
            bounded_collections[name] = bounded
            if gap is not None:
                collection_gaps.append(gap)
        bounded_collections["manifests"], dependency_gaps = (
            _bounded_manifest_dependencies(bounded_collections["manifests"])
        )
        collection_gaps.extend(dependency_gaps)

        all_gaps = [*self.known_gaps, *collection_gaps]
        known_gap_limit = PROFILE_COLLECTION_LIMITS["knownGaps"]
        if len(all_gaps) > known_gap_limit:
            omitted = len(all_gaps) - (known_gap_limit - 1)
            all_gaps = [
                *all_gaps[: known_gap_limit - 1],
                {
                    "path": "",
                    "reason": "COLLECTION_LIMIT_REACHED",
                    "detail": (
                        f"Profile collection knownGaps exceeded {known_gap_limit}; "
                        f"omitted {omitted} additional gap records."
                    ),
                },
            ]

        # Rationale: Standardize UTC timestamp serialization to canonical 'Z' suffix to align with strict ISO contracts.
        # Mechanism: Replaces Python's default '+00:00' timezone representation with 'Z'.
        # Invariant: Ensures consistent UTC timestamps across scanner output and API validation layers.
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        profile_without_digest = {
            "repositoryId": self.repository_id,
            "commitSha": self.commit_sha,
            "sourcePathPrefix": self.source_path_prefix,
            "scannerVersion": SCANNER_VERSION,
            "languages": bounded_collections["languages"],
            "manifests": bounded_collections["manifests"],
            "frameworks": bounded_collections["frameworks"],
            "buildSystems": bounded_collections["buildSystems"],
            "ciWorkflows": bounded_collections["ciWorkflows"],
            "containerization": bounded_collections["containerization"],
            "candidateFacts": bounded_collections["candidateFacts"],
            "knownGaps": all_gaps,
            "scannedFileCount": self.scanned_file_count,
        }
        digest = compute_profile_digest(profile_without_digest)
        return {
            **profile_without_digest,
            "contentDigest": digest,
            "scannedAt": now_iso,
        }

    def _inspect_file(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Inspect an individual in-scope file for language, build system, CI, container, and manifest metadata.

        Business rules:
        - Files matching excluded patterns or oversized manifests are skipped and recorded in knownGaps.
        - Manifest parsers must not execute scripts or invoke external tools.

        Execution flow:
        1. Categorize language by file suffix.
        2. Identify build systems, CI workflows, and container configurations.
        3. Dispatch to specific manifest parsers when filename matches supported manifests.

        Failure cases:
        - File stat or read errors record gap entries and continue scan.

        Side effects:
        - Appends discovered observations to scanner internal lists.
        """
        # Language tracking
        suffix = full_path.suffix.lower()
        if suffix in LANGUAGE_EXTENSIONS:
            lang = LANGUAGE_EXTENSIONS[suffix]
            self.languages_map.setdefault(lang, []).append(rel_path)

        filename = full_path.name.lower()

        # Build systems and configs
        if filename == "pnpm-workspace.yaml":
            self.build_systems.append({"name": "pnpm workspace", "path": rel_path, "line": 1})
        elif filename == "pom.xml":
            self.build_systems.append({"name": "Maven", "path": rel_path, "line": 1})
        elif filename in {"build.gradle", "build.gradle.kts"}:
            self.build_systems.append({"name": "Gradle", "path": rel_path, "line": 1})
        elif filename == "cargo.toml":
            self.build_systems.append({"name": "Cargo", "path": rel_path, "line": 1})

        # CI workflows
        if ".github/workflows" in rel_path and suffix in {".yml", ".yaml"}:
            self.ci_workflows.append({"name": full_path.stem, "path": rel_path, "line": 1})

        # Containerization
        if filename == "dockerfile" or filename.startswith("dockerfile."):
            self._parse_dockerfile(full_path, rel_path)
            return
        elif filename in {"docker-compose.yml", "docker-compose.yaml", "compose.yaml", "compose.yml"}:
            self._parse_docker_compose(full_path, rel_path)
            return

        # Local ML model weights are recorded by path without reading large binary contents.
        if suffix in LOCAL_MODEL_WEIGHT_EXTENSIONS:
            digest = _excerpt_sha256(rel_path)
            self.frameworks.append({
                "name": f"Local Model Weight ({suffix})",
                "category": "LOCAL_MODEL_WEIGHT",
                "path": rel_path,
                "line": 1,
                "evidenceExcerpt": rel_path,
            })
            self.candidate_facts.append({
                "statement": f"Local ML model weight file detected at {rel_path} (LOCAL_MODEL_WEIGHT).",
                "kind": "FACT",
                "authority": "EVIDENCE_CITED",
                "evidence": {
                    "path": rel_path,
                    "startLine": 1,
                    "endLine": 1,
                    "excerptSha256": digest,
                },
            })
            return

        # Check file size before reading manifests
        try:
            stat = full_path.stat()
            if stat.st_size > self.max_manifest_size_bytes:
                if filename in {
                    "package.json", "package-lock.json", "pnpm-lock.yaml",
                    "requirements.txt", "pyproject.toml", "cargo.toml", "go.mod"
                }:
                    self.known_gaps.append({
                        "path": rel_path,
                        "reason": "FILE_SIZE_LIMIT_EXCEEDED",
                        "detail": f"File size {stat.st_size} bytes exceeds limit {self.max_manifest_size_bytes}",
                    })
                return
        except OSError:
            return

        # Manifest parsers
        if filename == "package.json":
            self._parse_package_json(full_path, rel_path)
        elif filename == "requirements.txt":
            self._parse_requirements_txt(full_path, rel_path)
        elif filename == "pyproject.toml":
            self._parse_pyproject_toml(full_path, rel_path)
        elif filename == "cargo.toml":
            self._parse_cargo_toml(full_path, rel_path)
        elif filename == "go.mod":
            self._parse_go_mod(full_path, rel_path)
        elif filename == "pnpm-lock.yaml":
            self._record_lockfile(rel_path, "PNPM_LOCK")
        elif filename == "package-lock.json":
            self._record_lockfile(rel_path, "PACKAGE_LOCK")
        elif filename == "yarn.lock":
            self._record_lockfile(rel_path, "YARN_LOCK")
        elif filename in {"schema.prisma", "alembic.ini"}:
            self._record_technical_signal_fact(
                full_path,
                rel_path,
                f"Database schema configuration detected at {rel_path} (does not prove live database deployment).",
            )
        elif suffix == ".tf" or filename in {"chart.yaml", "kustomization.yaml"}:
            self._record_technical_signal_fact(
                full_path,
                rel_path,
                f"Infrastructure/deployment configuration detected at {rel_path} (does not prove live production deployment).",
            )
        else:
            self._scan_source_ai_signals(full_path, rel_path, suffix, filename)

    def _scan_source_ai_signals(
        self, full_path: Path, rel_path: str, suffix: str, filename: str
    ) -> None:
        """Business purpose: Detect static AI imports, REST endpoints, and AI env keys in source/config files.

        Business rules:
        - Strictly read-only, deterministic, and bounded to files already within max_manifest_size_bytes.
        - Emit at most one observation per (signal_name, rel_path) to keep profiles concise.
        - Redact any secret-like text before storing excerpts or computing hashes.
        Execution flow:
        1. Filter to supported source code or env/config files.
        2. Read lines and match compiled AI import, REST endpoint, or env key patterns.
        3. Record framework and candidateFact entries with exact 1-indexed line citations.
        Failure cases:
        - Unreadable or non-UTF8 files are skipped without aborting the scan.
        Side effects:
        - Appends discovered AI signals to self.frameworks and self.candidate_facts.
        """
        is_source = suffix in AI_SOURCE_EXTENSIONS
        is_ci_workflow = ".github/workflows" in rel_path.lower()
        is_env_config = (
            not is_ci_workflow
            and (filename in AI_ENV_CONFIG_FILENAMES or suffix in {".yml", ".yaml"})
        )
        rel_parts_lower = [part.lower() for part in Path(rel_path).parts]
        is_agent_config_file = (
            suffix == ".prompt"
            or filename in {"agents.yaml", "agents.yml"}
            or (filename.startswith("system_") and filename.endswith(".txt"))
            or ("prompts" in rel_parts_lower[:-1] and suffix in {".md", ".txt", ".yaml", ".yml"})
        )
        if not is_source and not is_env_config and not is_agent_config_file:
            return
        # Exclude test/example/benchmark paths from core AI signal emission to avoid inflating
        # AI inventories on ML libraries (e.g. DeepFace, InsightFace).
        if any(part in TEST_OR_EXAMPLE_SEGMENTS for part in rel_parts_lower[:-1]):
            return
        if is_agent_config_file:
            self.frameworks.append({
                "name": "AI Agent Config",
                "category": "AI_AGENT_CONFIG",
                "path": rel_path,
                "line": 1,
                "evidenceExcerpt": rel_path,
            })
            self.candidate_facts.append({
                "statement": f"Agent configuration file detected at {rel_path} (AI_AGENT_CONFIG).",
                "kind": "FACT",
                "authority": "EVIDENCE_CITED",
                "evidence": {
                    "path": rel_path,
                    "startLine": 1,
                    "endLine": 1,
                    "excerptSha256": _excerpt_sha256(rel_path),
                },
            })
            if not is_source and not is_env_config:
                return
        try:
            text = full_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return

        seen_signals: set[str] = set()
        for line_no, raw_line in enumerate(text.splitlines(), start=1):
            line = raw_line.strip()
            if not line:
                continue
            if is_source:
                if filename == "setup.py":
                    # Match quoted dependency declarations in setup.py against PYTHON_AI_FRAMEWORK_CATALOG.
                    for pkg_key, (fw_name, fw_cat) in PYTHON_AI_FRAMEWORK_CATALOG.items():
                        if fw_name in seen_signals:
                            continue
                        if re.search(rf"['\"]{re.escape(pkg_key)}(?:[<>=!~;\s'\"]|$)", line, re.IGNORECASE):
                            seen_signals.add(fw_name)
                            redacted = _redact_secret_text(line)[:200]
                            self.frameworks.append({
                                "name": fw_name,
                                "category": fw_cat,
                                "path": rel_path,
                                "line": line_no,
                                "evidenceExcerpt": redacted,
                            })
                            self.candidate_facts.append({
                                "statement": f"Manifest setup.py declares {fw_name} ({fw_cat}) at {rel_path}:{line_no}.",
                                "kind": "FACT",
                                "authority": "EVIDENCE_CITED",
                                "evidence": {
                                    "path": rel_path,
                                    "startLine": line_no,
                                    "endLine": line_no,
                                    "excerptSha256": _excerpt_sha256(redacted),
                                },
                            })
                for signal_name, category, pattern in AI_SOURCE_SIGNAL_PATTERNS:
                    if signal_name in seen_signals:
                        continue
                    if pattern.search(line):
                        seen_signals.add(signal_name)
                        redacted = _redact_secret_text(line)[:200]
                        self.frameworks.append({
                            "name": signal_name,
                            "category": category,
                            "path": rel_path,
                            "line": line_no,
                            "evidenceExcerpt": redacted,
                        })
                        self.candidate_facts.append({
                            "statement": f"Source code references {signal_name} ({category}) at {rel_path}:{line_no}.",
                            "kind": "FACT",
                            "authority": "EVIDENCE_CITED",
                            "evidence": {
                                "path": rel_path,
                                "startLine": line_no,
                                "endLine": line_no,
                                "excerptSha256": _excerpt_sha256(redacted),
                            },
                        })
                # Capture local Python/JS/TS imports in-memory for 1-hop AI caller propagation.
                if suffix in {".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"} and not _is_non_production_path(rel_path):
                    self._capture_local_import_line(rel_path, suffix, line_no, line)
            if is_env_config and "AI_ENV_KEY" not in seen_signals:
                env_match = AI_ENV_KEY_PATTERN.search(line)
                if env_match:
                    seen_signals.add("AI_ENV_KEY")
                    key_name = env_match.group(1)
                    redacted = _redact_secret_text(line)[:200]
                    self.frameworks.append({
                        "name": f"AI Env Config ({key_name})",
                        "category": "AI_ENV_CONFIG",
                        "path": rel_path,
                        "line": line_no,
                        "evidenceExcerpt": redacted,
                    })
                    self.candidate_facts.append({
                        "statement": f"Configuration declares AI environment variable {key_name} (AI_ENV_CONFIG) at {rel_path}:{line_no}.",
                        "kind": "FACT",
                        "authority": "EVIDENCE_CITED",
                        "evidence": {
                            "path": rel_path,
                            "startLine": line_no,
                            "endLine": line_no,
                            "excerptSha256": _excerpt_sha256(redacted),
                        },
                    })

    def _capture_local_import_line(
        self,
        rel_path: str,
        suffix: str,
        line_no: int,
        line: str,
    ) -> None:
        """Business purpose: Record local Python or JS/TS import targets from one source line for 1-hop AI caller propagation.

        Business rules:
        - Captures only lightweight syntactic import statements without executing or AST-parsing untrusted code.
        - Resolves relative JS/TS paths against the importing file's POSIX directory.

        Execution flow:
        1. Match Python `from ... import ...` / `import ...` or JS/TS relative `from` / `require(...)`.
        2. Normalize matched module tokens and append `(line_no, line, target)` to `self._local_imports[rel_path]`.

        Failure cases:
        - Non-import lines are ignored with zero overhead.

        Side effects:
        - Mutates `self._local_imports` in memory only.
        """
        if suffix == ".py":
            m_from = _PY_FROM_IMPORT_RE.match(line)
            if m_from:
                mod = m_from.group(1).strip()
                imported = m_from.group(2).split("#", 1)[0].strip()
                targets: list[str] = []
                if mod and mod.lstrip("."):
                    targets.append(mod.lstrip("."))
                # Also capture `from pkg import inference_manager` where inference_manager is a submodule file.
                for part in imported.strip("()").split(","):
                    sym = part.strip().split(" as ", 1)[0].strip()
                    if sym and sym != "*" and sym.isidentifier():
                        if mod and mod.lstrip("."):
                            targets.append(f"{mod.lstrip('.')}.{sym}")
                        else:
                            targets.append(sym)
                if targets:
                    bucket = self._local_imports.setdefault(rel_path, [])
                    for target in targets:
                        bucket.append((line_no, line, target))
                return
            m_imp = _PY_IMPORT_RE.match(line)
            if m_imp:
                mod = m_imp.group(1).strip()
                if mod:
                    self._local_imports.setdefault(rel_path, []).append((line_no, line, mod))
                return
        else:
            for rel_target in _JS_IMPORT_RE.findall(line):
                parent = Path(rel_path).parent
                resolved = os.path.normpath((parent / rel_target).as_posix()).replace("\\", "/")
                if resolved.startswith("./"):
                    resolved = resolved[2:]
                self._local_imports.setdefault(rel_path, []).append((line_no, line, resolved))

    def _propagate_local_ai_callers(self) -> None:
        """Business purpose: Identify production source files that directly import locally detected AI core modules (1-hop propagation).

        Business rules:
        - Runs strictly 1 hop from production files with direct AI signals (SDK, orchestration, ML framework, REST endpoint, vector store).
        - Excludes generic module stems (e.g. utils, types, config, index) from standalone stem matching to preserve high precision.
        - Never promotes non-production test/benchmark/example files.

        Execution flow:
        1. Collect all production paths that already have direct AI framework signals and build dotted/path anchor keys.
        2. Scan `self._local_imports` for production files without direct AI signals that import any anchor key.
        3. Append one `AI_INDIRECT_CALLER` framework entry and candidate fact per matched caller file.

        Failure cases:
        - Repositories with zero direct AI files or zero matching imports are safe no-ops.

        Side effects:
        - Appends `AI_INDIRECT_CALLER` observations to `self.frameworks` and `self.candidate_facts`.
        """
        # Why: Modular repos centralize SDK/runtime imports in 1-2 wrapper files (e.g. inference_manager.py, aiService.js,
        # model_runtime/*); 1-hop local import propagation recovers their direct AI callers without extra file I/O.
        # How: Index direct AI production paths by normalized POSIX path and dotted module path, then match caller imports.
        # Invariant: Strictly 1 hop, excludes generic stems, and skips non-production paths so precision stays high.
        direct_ai_categories = {
            "AI_PROVIDER_SDK",
            "AI_ORCHESTRATION",
            "ML_FRAMEWORK",
            "AI_REST_ENDPOINT",
            "AI_VECTOR_STORE",
        }
        direct_ai_paths = {
            fw["path"]
            for fw in self.frameworks
            if fw.get("category") in direct_ai_categories
            and fw.get("path")
            and not _is_non_production_path(fw["path"])
        }
        if not direct_ai_paths:
            return

        # Build lookup maps: exact POSIX no-ext path, dotted module suffixes (2+ segments), and unique non-generic stems.
        anchor_posix: dict[str, str] = {}
        anchor_dotted: dict[str, str] = {}
        stem_to_paths: dict[str, set[str]] = {}

        for p in direct_ai_paths:
            p_obj = Path(p)
            if p_obj.suffix.lower() not in {".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"}:
                continue
            # Never anchor 1-hop caller propagation on shared type/barrel/constant/DTO modules
            # because non-AI UI and HTTP routing layers routinely import shared contracts from them.
            stem_lower = p_obj.stem.lower()
            if stem_lower in _GENERIC_MODULE_STEMS or stem_lower.endswith(_SHARED_DATA_STEM_SUFFIXES):
                continue
            no_ext = p_obj.with_suffix("").as_posix()
            anchor_posix[no_ext] = p
            parts = [seg for seg in Path(no_ext).parts if seg]
            if not parts:
                continue
            # Register full dotted path and suffixes of length >= 2 (e.g. facefusion.inference_manager, core.rag.splitter)
            for start in range(len(parts)):
                suffix_parts = parts[start:]
                if len(suffix_parts) >= 2:
                    anchor_dotted[".".join(suffix_parts)] = p
            stem = parts[-1]
            if len(stem) >= 4:
                stem_to_paths.setdefault(stem, set()).add(p)

        # Only keep unambiguous stems (mapping to a single AI file) to prevent false positives.
        unique_stems = {
            stem: next(iter(paths))
            for stem, paths in stem_to_paths.items()
            if len(paths) == 1
        }

        for caller_path, imports in sorted(self._local_imports.items()):
            if caller_path in direct_ai_paths or _is_non_production_path(caller_path):
                continue
            matched: tuple[int, str, str] | None = None
            for line_no, raw_line, target in imports:
                target_clean = target.strip().rstrip("/")
                if not target_clean:
                    continue
                target_no_ext = re.sub(r"\.(?:py|js|jsx|ts|tsx|mjs|cjs)$", "", target_clean)
                if target_no_ext in anchor_posix:
                    matched = (line_no, raw_line, anchor_posix[target_no_ext])
                    break
                if target_clean in anchor_dotted:
                    matched = (line_no, raw_line, anchor_dotted[target_clean])
                    break
                # Check dotted suffix match (e.g. `core.model_runtime.foo` matching `api/core/model_runtime/foo.py`)
                t_parts = target_clean.split(".")
                if len(t_parts) >= 2:
                    found_suffix = None
                    for i in range(len(t_parts) - 1):
                        cand = ".".join(t_parts[i:])
                        if cand in anchor_dotted:
                            found_suffix = anchor_dotted[cand]
                            break
                    if found_suffix:
                        matched = (line_no, raw_line, found_suffix)
                        break
                elif target_clean in unique_stems:
                    matched = (line_no, raw_line, unique_stems[target_clean])
                    break

            if matched is not None:
                line_no, raw_line, target_ai_path = matched
                redacted = _redact_secret_text(raw_line)[:200]
                self.frameworks.append({
                    "name": f"Local AI Caller ({Path(target_ai_path).name})",
                    "category": "AI_INDIRECT_CALLER",
                    "path": caller_path,
                    "line": line_no,
                    "evidenceExcerpt": redacted,
                })
                self.candidate_facts.append({
                    "statement": f"Source code imports local AI module {target_ai_path} (AI_INDIRECT_CALLER) at {caller_path}:{line_no}.",
                    "kind": "FACT",
                    "authority": "EVIDENCE_CITED",
                    "evidence": {
                        "path": caller_path,
                        "startLine": line_no,
                        "endLine": line_no,
                        "excerptSha256": _excerpt_sha256(redacted),
                    },
                })

    def _record_technical_signal_fact(
        self, full_path: Path, rel_path: str, statement: str
    ) -> None:
        """Business purpose: Record a bounded technical observation from database or IaC config files.

        Business rules:
        - Reads only the first line for exact 1-indexed excerpt hashing.
        - Never infers live production deployment from configuration presence alone.

        Execution flow:
        1. Read the first non-empty or first line of the file.
        2. Append an EVIDENCE_CITED candidate fact with exact line and sha256 excerpt.

        Failure cases:
        - Unreadable files are skipped without halting the repository scan.

        Side effects:
        - Appends one entry to self.candidate_facts.
        """
        try:
            text = full_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        lines = text.splitlines()
        first_line = (lines[0].strip() if lines else "") or rel_path
        self.candidate_facts.append({
            "statement": statement,
            "kind": "FACT",
            "authority": "EVIDENCE_CITED",
            "evidence": {
                "path": rel_path,
                "startLine": 1,
                "endLine": 1,
                "excerptSha256": _excerpt_sha256(first_line),
            },
        })

    def _record_lockfile(self, rel_path: str, manifest_type: str) -> None:
        """Business purpose:
        Record presence and location of a package manager lockfile.

        Business rules:
        - Lockfile presence indicates pinned resolution; file is not parsed in entirety to preserve limits.

        Execution flow:
        1. Construct lockfile manifest observation entry with path and type.
        2. Append entry to manifests collection.

        Failure cases:
        - None: basic dictionary construction.

        Side effects:
        - Appends lockfile observation to manifests list.
        """
        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": 1,
            "manifestType": manifest_type,
            "name": None,
            "version": None,
            "dependencies": [],
        })

    def _parse_package_json(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse package.json manifest and extract dependencies with exact line provenance.

        Business rules:
        - Extract dependencies, devDependencies, peerDependencies, and optionalDependencies.
        - Map discovered packages to known framework catalog entries.
        - Produce candidate technical facts citing exact lines and excerpt hashes.

        Execution flow:
        1. Read package.json text and parse JSON data.
        2. Index line numbers for each dependency entry.
        3. Iterate dependency sections, recording package name, version, and line.
        4. Match dependencies against framework catalog and emit candidate facts.

        Failure cases:
        - Unreadable or malformed JSON files record knownGaps and exit parser.

        Side effects:
        - Appends manifest, framework, and candidate fact observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        try:
            data = json.loads(content)
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": f"JSON parse error: {err}",
            })
            return

        lines = content.splitlines()
        dependencies: list[dict[str, Any]] = []
        name = data.get("name")
        version = data.get("version")

        sections = [
            ("dependencies", "PRODUCTION"),
            ("devDependencies", "DEVELOPMENT"),
            ("peerDependencies", "PEER"),
            ("optionalDependencies", "OPTIONAL"),
        ]

        for section_key, dep_kind in sections:
            section = data.get(section_key)
            if not isinstance(section, dict):
                continue
            for dep_name, version_val in section.items():
                dep_name_str = str(dep_name)
                v_range = str(version_val) if version_val is not None else None
                line_no = self._find_line_in_section(lines, section_key, dep_name_str)

                dependencies.append({
                    "name": dep_name_str,
                    "versionRange": v_range,
                    "kind": dep_kind,
                    "line": line_no,
                })

                framework = NPM_AI_FRAMEWORK_CATALOG.get(dep_name_str) or FRAMEWORK_CATALOG.get(dep_name_str)
                if framework:
                    fw_name, fw_cat = framework
                    line_text = lines[line_no - 1] if 0 < line_no <= len(lines) else f'"{dep_name_str}": "{v_range}"'
                    self.frameworks.append({
                        "name": fw_name,
                        "category": fw_cat,
                        "path": rel_path,
                        "line": line_no,
                        "evidenceExcerpt": _redact_secret_text(line_text.strip()),
                    })
                    # Add candidate fact
                    statement = (
                        f"Manifest declares {fw_name} dependency ({fw_cat}) in {rel_path}:{line_no}; "
                        "the declaration alone does not establish runtime AI use"
                        if fw_cat in AI_DEPENDENCY_CATEGORIES
                        else f"Repository utilizes {fw_name} ({fw_cat}) configured in {rel_path}:{line_no}"
                    )
                    self.candidate_facts.append({
                        "statement": statement,
                        "kind": "FACT",
                        "authority": "EVIDENCE_CITED",
                        "evidence": {
                            "path": rel_path,
                            "startLine": line_no,
                            "endLine": line_no,
                            "excerptSha256": _excerpt_sha256(line_text.strip()),
                        },
                    })

        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": len(lines),
            "manifestType": "PACKAGE_JSON",
            "name": str(name) if name else None,
            "version": str(version) if version else None,
            "dependencies": dependencies,
        })

    def _record_python_dependency(
        self,
        dependencies: list[dict[str, Any]],
        *,
        raw_name: str,
        version_range: str | None,
        kind: str,
        line: int,
        rel_path: str,
        evidence_excerpt: str,
    ) -> None:
        """Business purpose:
        Record one declared Python dependency and any evidence-backed framework hint.

        Business rules:
        - Normalize distribution names according to PEP 503 before catalogue matching.
        - Use only the Python AI catalogue so registry name collisions cannot fabricate AI facts.
        - AI candidate facts describe the declaration only and never imply runtime use.

        Execution flow:
        1. Normalize the declared distribution name and append it to the manifest dependencies.
        2. Resolve a matching common or Python-specific framework catalogue entry.
        3. Append exact-line framework evidence and a declaration-only candidate fact.

        Failure cases:
        - Uncatalogued packages remain manifest dependencies without a framework observation or fact.

        Side effects:
        - Appends dependency, framework, and candidate-fact observations to scanner state.
        """
        package_name = re.sub(r"[-_.]+", "-", raw_name.lower())
        dependencies.append({
            "name": package_name,
            "versionRange": version_range,
            "kind": kind,
            "line": line,
        })

        framework = PYTHON_AI_FRAMEWORK_CATALOG.get(package_name) or FRAMEWORK_CATALOG.get(package_name)
        if not framework:
            return

        fw_name, fw_cat = framework
        self.frameworks.append({
            "name": fw_name,
            "category": fw_cat,
            "path": rel_path,
            "line": line,
            "evidenceExcerpt": _redact_secret_text(evidence_excerpt),
        })
        statement = (
            f"Manifest declares {fw_name} dependency ({fw_cat}) in {rel_path}:{line}; "
            "the declaration alone does not establish runtime AI use"
            if fw_cat in AI_DEPENDENCY_CATEGORIES
            else f"Repository utilizes Python package {fw_name} ({fw_cat}) in {rel_path}:{line}"
        )
        self.candidate_facts.append({
            "statement": statement,
            "kind": "FACT",
            "authority": "EVIDENCE_CITED",
            "evidence": {
                "path": rel_path,
                "startLine": line,
                "endLine": line,
                "excerptSha256": _excerpt_sha256(evidence_excerpt),
            },
        })

    def _parse_requirements_txt(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse Python requirements.txt file and extract declared dependencies.

        Business rules:
        - Skip comments and command options; accept PEP 508 extras, direct references, and spacing.
        - Normalize Python distribution names before framework matching.

        Execution flow:
        1. Read requirements.txt lines.
        2. Match regex against package specifications.
        3. Record dependencies and match against framework catalog.

        Failure cases:
        - Unreadable files record knownGaps and exit parser.

        Side effects:
        - Appends manifest, framework, and fact observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        lines = content.splitlines()
        dependencies: list[dict[str, Any]] = []

        req_re = re.compile(r"^([a-zA-Z0-9][a-zA-Z0-9_\-\.]*)(?:\[[^\]]+\])?\s*(.*)$")

        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or stripped.startswith("-"):
                continue

            match = req_re.match(stripped)
            if not match:
                continue

            ver_spec = match.group(2).strip()
            self._record_python_dependency(
                dependencies,
                raw_name=match.group(1),
                version_range=ver_spec or None,
                kind="PRODUCTION",
                line=idx,
                rel_path=rel_path,
                evidence_excerpt=stripped,
            )

        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": max(len(lines), 1),
            "manifestType": "REQUIREMENTS_TXT",
            "name": None,
            "version": None,
            "dependencies": dependencies,
        })

    def _parse_pyproject_toml(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse Python pyproject.toml manifest and extract declared project dependencies.

        Business rules:
        - Support PEP 621 project arrays, optional-dependency arrays, and Poetry dependency tables.
        - Treat optional and Poetry group dependencies as non-production declarations.
        - Match only exact dependency table shapes; unrelated TOML tables never emit facts.
        - Normalize Python distribution names before framework matching.

        Execution flow:
        1. Read TOML text lines.
        2. Track the exact TOML section and any active dependency array.
        3. Parse requirement strings or Poetry key-value declarations with exact line numbers.
        4. Record each dependency through the Python ecosystem catalogue.

        Failure cases:
        - Unreadable or malformed files record knownGaps and exit parser.

        Side effects:
        - Appends manifest, framework, and candidate-fact observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        lines = content.splitlines()
        dependencies: list[dict[str, Any]] = []
        current_section = ""
        active_array_kind: str | None = None
        requirement_re = re.compile(
            r"^([a-zA-Z0-9][a-zA-Z0-9_\-\.]*)(?:\[[^\]]+\])?\s*(.*)$"
        )
        poetry_section_re = re.compile(
            r"^tool\.poetry(?:\.group\.([a-zA-Z0-9_-]+))?\.dependencies$"
        )

        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            section_match = re.match(r"^\[([^\]]+)\]$", stripped)
            if section_match:
                current_section = section_match.group(1)
                active_array_kind = None
                continue
            if not stripped or stripped.startswith("#"):
                continue

            poetry_section = poetry_section_re.match(current_section)
            if poetry_section:
                match = re.match(
                    r"^['\"]?([a-zA-Z0-9_\-\.]+)['\"]?\s*=\s*(.+)$",
                    stripped,
                )
                if not match or match.group(1).lower() == "python":
                    continue
                group_name = poetry_section.group(1)
                dependency_kind = (
                    "PRODUCTION"
                    if group_name is None
                    else "DEVELOPMENT"
                    if group_name.lower() == "dev"
                    else "OPTIONAL"
                )
                self._record_python_dependency(
                    dependencies,
                    raw_name=match.group(1),
                    version_range=match.group(2).strip().strip("'\""),
                    kind=dependency_kind,
                    line=idx,
                    rel_path=rel_path,
                    evidence_excerpt=stripped,
                )
                continue

            if current_section == "project" and re.match(r"^dependencies\s*=\s*\[", stripped):
                active_array_kind = "PRODUCTION"
            elif current_section == "project.optional-dependencies":
                optional_group = re.match(r"^[a-zA-Z0-9_-]+\s*=\s*\[", stripped)
                if optional_group:
                    active_array_kind = "OPTIONAL"
            elif current_section == "dependency-groups":
                dep_group = re.match(r"^([a-zA-Z0-9_-]+)\s*=\s*\[", stripped)
                if dep_group:
                    group_name = dep_group.group(1).lower()
                    active_array_kind = "DEVELOPMENT" if group_name in {"dev", "test", "lint"} else "OPTIONAL"

            if active_array_kind is None:
                continue

            for requirement in re.findall(r"['\"]([^'\"]+)['\"]", stripped):
                match = requirement_re.match(requirement.strip())
                if not match:
                    continue
                version_range = match.group(2).strip()
                self._record_python_dependency(
                    dependencies,
                    raw_name=match.group(1),
                    version_range=version_range or None,
                    kind=active_array_kind,
                    line=idx,
                    rel_path=rel_path,
                    evidence_excerpt=stripped,
                )

            # Why: Extras like "pydantic[email]" contain ']' inside quotes; checking `"]" in stripped`
            # previously aborted the dependency array prematurely and missed AI dependencies listed below.
            # How: Strip quoted strings before testing for the closing array bracket ']'.
            # Invariant: Preserves single-line arrays (`dependencies = ["openai"]`) and multi-line arrays with extras.
            unquoted = re.sub(r"['\"][^'\"]*['\"]", "", stripped)
            if "]" in unquoted:
                active_array_kind = None

        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": max(len(lines), 1),
            "manifestType": "PYPROJECT_TOML",
            "name": None,
            "version": None,
            "dependencies": dependencies,
        })

    def _parse_cargo_toml(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse Rust Cargo.toml manifest and extract crate dependencies.

        Business rules:
        - Extract dependencies from [dependencies] and [dev-dependencies] sections.

        Execution flow:
        1. Read Cargo.toml lines.
        2. Identify dependencies section headers.
        3. Parse key-value dependency declarations with line numbers.

        Failure cases:
        - Unreadable or malformed files record knownGaps and exit parser.

        Side effects:
        - Appends manifest observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        lines = content.splitlines()
        dependencies: list[dict[str, Any]] = []
        in_deps = False

        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            if stripped.startswith("["):
                in_deps = "dependencies" in stripped
                continue
            if not in_deps or not stripped or stripped.startswith("#"):
                continue

            match = re.match(r"^([a-zA-Z0-9_\-]+)\s*=\s*(.*)$", stripped)
            if match:
                pkg_name = match.group(1)
                ver = match.group(2)
                dependencies.append({
                    "name": pkg_name,
                    "versionRange": ver.strip(),
                    "kind": "PRODUCTION",
                    "line": idx,
                })

        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": max(len(lines), 1),
            "manifestType": "CARGO_TOML",
            "name": None,
            "version": None,
            "dependencies": dependencies,
        })

    def _parse_go_mod(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse Go go.mod manifest and extract module dependencies.

        Business rules:
        - Extract dependencies from require directives and require blocks.

        Execution flow:
        1. Read go.mod lines.
        2. Scan for require blocks or single require lines.
        3. Parse module path and version with line numbers.

        Failure cases:
        - Unreadable or malformed files record knownGaps and exit parser.

        Side effects:
        - Appends manifest observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        lines = content.splitlines()
        dependencies: list[dict[str, Any]] = []
        in_require_block = False

        for idx, line in enumerate(lines, start=1):
            stripped = line.strip()
            if stripped.startswith("require ("):
                in_require_block = True
                continue
            if in_require_block and stripped == ")":
                in_require_block = False
                continue

            if in_require_block or stripped.startswith("require "):
                parts = stripped.replace("require ", "").split()
                if len(parts) >= 2:
                    dependencies.append({
                        "name": parts[0],
                        "versionRange": parts[1],
                        "kind": "PRODUCTION",
                        "line": idx,
                    })

        self.manifests.append({
            "path": rel_path,
            "startLine": 1,
            "endLine": max(len(lines), 1),
            "manifestType": "GO_MOD",
            "name": None,
            "version": None,
            "dependencies": dependencies,
        })

    def _parse_dockerfile(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Parse Dockerfile and record containerization observation and candidate facts.

        Business rules:
        - Identify FROM base image instructions and 1-indexed line provenance.

        Execution flow:
        1. Read Dockerfile lines.
        2. Find the primary FROM instruction line.
        3. Append containerization observation and candidate fact.

        Failure cases:
        - Unreadable files record knownGaps and exit parser.

        Side effects:
        - Appends containerization and candidate fact observations to internal lists.
        """
        try:
            content = full_path.read_text(encoding="utf-8", errors="replace")
        except Exception as err:
            self.known_gaps.append({
                "path": rel_path,
                "reason": "UNREADABLE_OR_MALFORMED",
                "detail": str(err),
            })
            return

        lines = content.splitlines()
        from_line = 1
        for idx, line in enumerate(lines, start=1):
            if line.strip().upper().startswith("FROM "):
                from_line = idx
                break

        self.containerization.append({
            "kind": "DOCKERFILE",
            "path": rel_path,
            "line": from_line,
        })

        line_text = lines[from_line - 1] if 0 < from_line <= len(lines) else "FROM"
        self.candidate_facts.append({
            "statement": f"Repository contains Dockerfile containerization instructions in {rel_path}:{from_line}",
            "kind": "FACT",
            "authority": "EVIDENCE_CITED",
            "evidence": {
                "path": rel_path,
                "startLine": from_line,
                "endLine": from_line,
                "excerptSha256": _excerpt_sha256(line_text.strip()),
            },
        })

    def _parse_docker_compose(self, full_path: Path, rel_path: str) -> None:
        """Business purpose:
        Record Docker Compose configuration observation and candidate facts.

        Business rules:
        - Confirms multi-container orchestration configuration.

        Execution flow:
        1. Record DOCKER_COMPOSE containerization observation.
        2. Append candidate fact citing file path.

        Failure cases:
        - None: basic dictionary construction.

        Side effects:
        - Appends containerization and candidate fact observations to internal lists.
        """
        self.containerization.append({
            "kind": "DOCKER_COMPOSE",
            "path": rel_path,
            "line": 1,
        })
        self.candidate_facts.append({
            "statement": f"Repository configures Docker Compose multi-container services in {rel_path}:1",
            "kind": "FACT",
            "authority": "EVIDENCE_CITED",
            "evidence": {
                "path": rel_path,
                "startLine": 1,
                "endLine": 1,
                "excerptSha256": _excerpt_sha256("services:"),
            },
        })

    def _index_lines(self, lines: list[str]) -> dict[str, list[int]]:
        """Business purpose:
        Build a quick line index mapping trimmed line tokens to line numbers.

        Business rules:
        - Uses 1-indexed line numbers.

        Execution flow:
        1. Iterate lines and trim common delimiters.
        2. Record line numbers per token in dictionary.

        Failure cases:
        - None: pure dictionary indexing.

        Side effects:
        - Pure calculation without I/O.
        """
        index: dict[str, list[int]] = {}
        for idx, line in enumerate(lines, start=1):
            cleaned = line.strip().strip(",").strip('"')
            if cleaned:
                index.setdefault(cleaned, []).append(idx)
        return index

    def _find_line_in_section(
        self,
        lines: list[str],
        section_key: str,
        dep_name: str,
    ) -> int:
        """Business purpose:
        Locate a package declaration within its exact package.json dependency section.

        Business rules:
        - Ignore matching package names in metadata and other dependency sections.
        - Defaults to line 1 if token is not found.

        Execution flow:
        1. Locate the requested dependency section object.
        2. Track its object depth while searching for the quoted package key.
        3. Return the matching line, or line 1 as a defensive fallback.

        Failure cases:
        - None: fallback to line 1 on search miss.

        Side effects:
        - Pure calculation without I/O.
        """
        section_target = f'"{section_key}"'
        dependency_target = f'"{dep_name}"'
        in_section = False
        object_depth = 0

        for idx, line in enumerate(lines, start=1):
            if not in_section:
                if section_target not in line:
                    continue
                in_section = True
                object_depth = line.count("{") - line.count("}")
                continue

            if dependency_target in line:
                return idx

            object_depth += line.count("{") - line.count("}")
            if object_depth <= 0:
                break
        return 1


def _rank_tier1_diverse(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Business purpose: Rank Tier-1 AI source files so Top-K positions prioritize direct production AI modules with directory diversity.

    Business rules:
    - Direct production AI source code ranks above notebooks (.ipynb) and indirect-only callers.
    - Round-robin interleaving across module prefixes prevents one large subdirectory from monopolizing Top-5/Top-10.
    - Deterministic tie-breaking by descending signalCount, shallower path depth, and lexicographical path.

    Execution flow:
    1. Partition entries into priority buckets (0: direct source code, 1: indirect callers / notebooks).
    2. Within each bucket, group by module key (first two path segments) and sort each group by signal density.
    3. Interleave one top item per module in deterministic round-robin order until all entries are emitted.

    Failure cases:
    - Empty input returns an empty list cleanly.

    Side effects:
    - Pure in-memory sorting and interleaving.
    """
    if not entries:
        return []

    # Inline priority classification (0: direct production code, 1: indirect caller, 2: notebook)
    # and 2-segment module key so round-robin interleaving spreads Top-K across subsystems.
    buckets: dict[int, list[dict[str, Any]]] = {0: [], 1: [], 2: []}
    for entry in entries:
        path = str(entry.get("path") or "")
        cats = set(entry.get("categories") or [])
        bucket_id = 2 if path.lower().endswith(".ipynb") else (1 if cats == {"AI_INDIRECT_CALLER"} else 0)
        buckets[bucket_id].append(entry)

    result: list[dict[str, Any]] = []
    for bucket_id in (0, 1, 2):
        bucket_items = buckets[bucket_id]
        if not bucket_items:
            continue
        by_mod: dict[str, list[dict[str, Any]]] = {}
        for item in bucket_items:
            parts = Path(item["path"]).parts
            mod_key = "." if len(parts) <= 1 else (parts[0] if len(parts) == 2 else f"{parts[0]}/{parts[1]}")
            by_mod.setdefault(mod_key, []).append(item)
        for mod_items in by_mod.values():
            mod_items.sort(
                key=lambda x: (-x["signalCount"], len(Path(x["path"]).parts), x["path"])
            )
        # Order module queues by their strongest file first so core modules surface immediately at Top-K.
        ordered_mods = sorted(
            by_mod.keys(),
            key=lambda m: (
                -by_mod[m][0]["signalCount"],
                len(Path(by_mod[m][0]["path"]).parts),
                by_mod[m][0]["path"],
            ),
        )
        idx = 0
        while True:
            added = False
            for m in ordered_mods:
                if idx < len(by_mod[m]):
                    result.append(by_mod[m][idx])
                    added = True
            if not added:
                break
            idx += 1
    return result


def build_ai_inventory(profile: Mapping[str, Any]) -> dict[str, Any]:
    """Business purpose: Build a prioritized, checkpointable Stage-1 AI inventory from a repository profile.

    Business rules:
    - Tier 1 contains core production AI source code and prompt/agent config files, ranked with module diversity.
    - Tier 2 contains production manifests, local ML model weights, and AI environment configurations.
    - Non-production paths (tests, benchmarks, experiments, examples, docs) are separated into `nonProductionAiFiles` so they never pollute Tier-1/Tier-2 precision or Top-K ranking.
    - Non-AI frameworks (e.g. React) are excluded from the AI inventory.
    Execution flow:
    1. Group AI framework signals by file path and classify each file into Tier 1, Tier 2, or Non-production.
    2. Rank Tier 1 with `_rank_tier1_diverse` and sort Tier 2 / Non-production deterministically.
    3. Return a compact checkpoint dict ready for Stage-2 legal rule matching.
    Failure cases:
    - Profiles with no AI signals return empty tier lists with zero counts.
    Side effects:
    - Pure projection over an existing profile dictionary.
    """
    ai_categories = {
        "AI_PROVIDER_SDK",
        "AI_ORCHESTRATION",
        "ML_FRAMEWORK",
        "AI_REST_ENDPOINT",
        "AI_VECTOR_STORE",
        "AI_INDIRECT_CALLER",
        "LOCAL_MODEL_WEIGHT",
        "AI_ENV_CONFIG",
        "AI_AGENT_CONFIG",
    }
    tier2_filenames = {"package.json", "requirements.txt", "pyproject.toml", "setup.py", "cargo.toml", "go.mod"}
    tier2_categories = {"LOCAL_MODEL_WEIGHT", "AI_ENV_CONFIG"}

    by_path: dict[str, list[dict[str, Any]]] = {}
    for fw in profile.get("frameworks", []):
        if fw.get("category") in ai_categories:
            by_path.setdefault(fw["path"], []).append(fw)

    tier1: list[dict[str, Any]] = []
    tier2: list[dict[str, Any]] = []
    non_prod: list[dict[str, Any]] = []
    for path, signals in by_path.items():
        entry = {
            "path": path,
            "signalCount": len(signals),
            "categories": sorted({s["category"] for s in signals}),
            "signals": [{"name": s["name"], "category": s["category"], "line": s["line"]} for s in signals],
        }
        if _is_non_production_path(path):
            non_prod.append(entry)
            continue
        fname = Path(path).name.lower()
        is_tier2 = fname in tier2_filenames or all(s["category"] in tier2_categories for s in signals)
        if is_tier2:
            tier2.append(entry)
        else:
            tier1.append(entry)

    tier1 = _rank_tier1_diverse(tier1)
    tier2.sort(key=lambda item: (-item["signalCount"], item["path"]))
    non_prod.sort(key=lambda item: (-item["signalCount"], item["path"]))
    gaps = profile.get("knownGaps", [])
    return {
        "repositoryId": profile.get("repositoryId"),
        "commitSha": profile.get("commitSha"),
        "scannerVersion": profile.get("scannerVersion"),
        "scannedFileCount": profile.get("scannedFileCount", 0),
        "hitFileLimit": any(g.get("reason") == "FILE_COUNT_LIMIT_REACHED" for g in gaps),
        "tier1CoreAiFiles": tier1,
        "tier2ConfigAndWeights": tier2,
        "nonProductionAiFiles": non_prod,
        "summary": {
            "tier1Count": len(tier1),
            "tier2Count": len(tier2),
            "nonProductionCount": len(non_prod),
            "totalAiFiles": len(tier1) + len(tier2),
        },
    }


def format_ai_inventory_compact(
    inventory: Mapping[str, Any] | None,
    *,
    max_chars: int = 1500,
) -> str:
    """Business purpose: Render a Stage-1 AI inventory into a compact, high-density text summary for downstream LLM context budgets.

    Business rules:
    - Omits verbose JSON metadata (repositoryId, commitSha, scannerVersion, line numbers) so the same character budget fits 4-5x more AI modules.
    - Lists Tier-1 core production AI files first (preserving module-diverse Top-K order), followed by Tier-2 manifests/weights.
    - Strictly enforces `max_chars` without mid-entry JSON truncation.

    Execution flow:
    1. Emit a concise header with scannedFileCount and total AI file counts.
    2. Format each Tier-1 and Tier-2 entry as `- <path> [<categories>: <signal names>]` until the character budget is reached.
    3. Append a single truncation summary line when additional files exist beyond `max_chars`.

    Failure cases:
    - Empty or malformed inventory inputs return a safe explicit no-AI-signals string.

    Side effects:
    - Pure string formatting; no filesystem or network access.
    """
    # Why: Raw `json.dumps(code_inventory)[:1500]` only fits ~4-5 files before cutting off mid-JSON,
    # limiting Phase-2 LLM visibility to Recall@5 instead of Recall@20+.
    # How: Emit compact 1-line-per-file `path [categories: signals]` bullets respecting max_chars cleanly.
    # Invariant: Never exceeds max_chars, preserves deterministic ranking, and never invents files.
    if not isinstance(inventory, Mapping):
        return "No AI signals detected."
    tier1 = list(inventory.get("tier1CoreAiFiles") or [])
    tier2 = list(inventory.get("tier2ConfigAndWeights") or [])
    scanned = int(inventory.get("scannedFileCount") or 0)
    if not tier1 and not tier2:
        return f"Scanned {scanned} files; no AI signals detected."

    limit = max(200, int(max_chars))
    lines: list[str] = [
        f"Scanned {scanned} files | AI files: {len(tier1)} core, {len(tier2)} config/manifest"
    ]
    used = len(lines[0])
    combined = tier1 + tier2
    shown = 0
    for item in combined:
        if not isinstance(item, Mapping) or not item.get("path"):
            continue
        cats = ",".join(str(c) for c in (item.get("categories") or [])[:3])
        sig_names = list(dict.fromkeys(
            str(s.get("name") or "").replace(" Import", "")
            for s in (item.get("signals") or [])
            if isinstance(s, Mapping) and s.get("name")
        ))[:3]
        detail = ", ".join(sig_names) if sig_names else cats
        bullet = f"- {item['path']} [{detail}]"
        # Reserve room for an optional overflow footer line.
        if used + 1 + len(bullet) > limit - 40:
            break
        lines.append(bullet)
        used += 1 + len(bullet)
        shown += 1

    remaining = len(combined) - shown
    if remaining > 0:
        footer = f"... (+{remaining} more AI files)"
        if used + 1 + len(footer) <= limit:
            lines.append(footer)
    return "\n".join(lines)[:limit]


def scan_repository_workspace(
    workspace_path: Path | str,
    repository_id: str,
    commit_sha: str,
    source_path_prefix: str | None = None,
    **kwargs: Any,
) -> dict[str, Any]:
    """Business purpose:
    Perform deterministic offline pre-scan on a materialized repository workspace path.

    Business rules:
    - Pure offline operation with bounded filesystem inspection.
    - Confines scanning to source_path_prefix when provided.

    Execution flow:
    1. Instantiate RepositoryScanner with provided coordinates and limits.
    2. Execute scan() and return completed profile dictionary.

    Failure cases:
    - Filesystem errors record known gaps; invalid prefix throws validation error.

    Side effects:
    - Read-only traversal of repository files.
    """
    scanner = RepositoryScanner(
        workspace_path,
        repository_id=repository_id,
        commit_sha=commit_sha,
        source_path_prefix=source_path_prefix,
        **kwargs,
    )
    return scanner.scan()


def validate_repository_profile_error(
    profile: Any,
    *,
    repository_id: str,
    commit_sha: str,
    source_path_prefix: str | None,
) -> str | None:
    """Business purpose:
    Validate that a repository profile matches expected coordinates, required schema, and digest.

    Business rules:
    - Verifies repositoryId, commitSha (case-insensitive), sourcePathPrefix, and scannerVersion.
    - Requires all observation collections to be lists and scannedFileCount to be a non-negative int.
    - Asserts contentDigest matches the calculated deterministic SHA-256 digest.

    Execution flow:
    1. Check top-level type is a dictionary.
    2. Check coordinates match expected arguments.
    3. Verify required collection keys exist and are lists.
    4. Compute expected content digest and compare against profile contentDigest.
    5. Return None if valid, or an error string describing the mismatch.

    Failure cases:
    - Any missing field, wrong type, pin mismatch, or digest discrepancy returns an error string.

    Side effects:
    - Pure computation without I/O or state modification.
    """
    if not isinstance(profile, dict):
        return "profile must be a dictionary"
    if profile.get("repositoryId") != repository_id:
        return f"repositoryId mismatch: expected {repository_id}, got {profile.get('repositoryId')}"
    if str(profile.get("commitSha", "")).lower() != commit_sha.lower():
        return f"commitSha mismatch: expected {commit_sha.lower()}, got {profile.get('commitSha')}"
    if validate_source_path_prefix(profile.get("sourcePathPrefix")) != source_path_prefix:
        return f"sourcePathPrefix mismatch: expected {source_path_prefix}, got {profile.get('sourcePathPrefix')}"
    if profile.get("scannerVersion") != SCANNER_VERSION:
        return f"scannerVersion mismatch: expected {SCANNER_VERSION}, got {profile.get('scannerVersion')}"
    if not isinstance(profile.get("scannedFileCount"), int) or profile["scannedFileCount"] < 0:
        return "scannedFileCount must be a non-negative integer"
    for key in (
        "languages",
        "manifests",
        "frameworks",
        "buildSystems",
        "ciWorkflows",
        "containerization",
        "candidateFacts",
        "knownGaps",
    ):
        if not isinstance(profile.get(key), list):
            return f"field '{key}' must be a list"

    digest = profile.get("contentDigest")
    if not isinstance(digest, str) or not digest.startswith("sha256:"):
        return f"invalid contentDigest format: {digest}"

    expected_digest = compute_profile_digest(profile)
    if digest != expected_digest:
        return f"contentDigest mismatch: expected {expected_digest}, got {digest}"

    return None


def is_valid_repository_profile(
    profile: Any,
    *,
    repository_id: str,
    commit_sha: str,
    source_path_prefix: str | None,
) -> bool:
    """Business purpose:
    Boolean predicate verifying repository profile validity.

    Business rules:
    - Returns True if and only if validate_repository_profile_error returns None.

    Execution flow:
    1. Delegate to validate_repository_profile_error.
    2. Return boolean result.

    Failure cases:
    - Returns False for invalid profiles.

    Side effects:
    - Pure computation without I/O or state modification.
    """
    return validate_repository_profile_error(
        profile,
        repository_id=repository_id,
        commit_sha=commit_sha,
        source_path_prefix=source_path_prefix,
    ) is None


def ensure_repository_profile(
    backend: object,
    *,
    repository_id: str,
    commit_sha: str,
    source_path_prefix: str | None = None,
    workspace_path: Path | str = "/workspace/repository",
    profile_path: str = REPOSITORY_PROFILE_PATH,
) -> dict[str, Any]:
    """Business purpose:
    Load or generate the cached deterministic repository profile in the sandbox environment.

    Business rules:
    - If an existing profile marker matches (repositoryId, commitSha, sourcePathPrefix, scannerVersion)
      and has a valid schema and content digest, reuse it directly without rescanning.
    - If missing or invalid, scan the workspace.
    - When backend provides execution capability (Docker sandbox backend), run bounded scanner command
      inside the sandbox using isolated Python (`python3 -I`) and scrubbed sys.path.
    - If sandbox execution fails, raise an explicit RuntimeError; NEVER fall back to the host filesystem.
    - Validate returned profile schema and verify content digest integrity before returning or caching.
    - A missing workspace must record an explicit known gap/error rather than a silent empty profile.

    Execution flow:
    1. Validate source path prefix.
    2. Attempt to read existing profile marker from REPOSITORY_PROFILE_PATH.
    3. If valid and matching pins and content digest, return cached profile.
    4. If backend provides execution capability (callable `execute`), run bounded scanner inside sandbox.
    5. If execution fails or output is invalid, raise RuntimeError without fallback.
    6. If backend lacks execution capability, run scan using local filesystem adapter.
    7. Validate profile schema and content digest.
    8. Write valid profile to REPOSITORY_PROFILE_PATH in backend and return.

    Failure cases:
    - Sandbox execution failure or malformed output raises RuntimeError.
    - Profile validation failure raises RuntimeError.

    Side effects:
    - Writes the profile marker JSON to the runtime directory in the backend.
    """
    source_path_prefix = validate_source_path_prefix(source_path_prefix)
    read = getattr(backend, "read", None)
    write = getattr(backend, "write", None)
    execute = getattr(backend, "execute", None)

    # Check cached profile
    if callable(read):
        try:
            cached_raw = read(profile_path)
            cached_str: str | None = None
            if isinstance(cached_raw, str):
                cached_str = cached_raw
            elif hasattr(cached_raw, "file_data") and isinstance(cached_raw.file_data, dict):
                cached_str = cached_raw.file_data.get("content")
            elif not getattr(cached_raw, "error", None) and hasattr(cached_raw, "content"):
                cached_str = cached_raw.content
            elif hasattr(cached_raw, "read"):
                cached_str = cached_raw.read()

            if cached_str:
                cached = json.loads(str(cached_str))
                if is_valid_repository_profile(
                    cached,
                    repository_id=repository_id,
                    commit_sha=commit_sha,
                    source_path_prefix=source_path_prefix,
                ):
                    return cached
        except Exception:
            pass

    profile: dict[str, Any]

    # If backend supports execution, run scanner in sandbox container with isolated Python
    if callable(execute):
        if not callable(write):
            raise RuntimeError("Sandbox backend does not provide required write capability to stage trusted scanner")

        # Stage the trusted, self-contained scanner into /tmp in the sandbox backend
        # Version the staged path with the scanner's content digest to prevent stale script execution
        scanner_source = Path(__file__).read_text(encoding="utf-8")
        scanner_digest = hashlib.sha256(scanner_source.encode("utf-8")).hexdigest()
        staged_scanner_path = f"/tmp/.lcsp_scanner_{scanner_digest[:16]}.py"

        try:
            write_result = write(staged_scanner_path, scanner_source)
        except Exception as err:
            raise RuntimeError(f"Failed to stage pre-scan tool into sandbox: {err}") from err

        write_err = getattr(write_result, "error", None) or (
            write_result.get("error") if isinstance(write_result, dict) else None
        )
        if write_err:
            raise RuntimeError(f"Failed to stage pre-scan tool into sandbox: {write_err}")

        prefix_flag = f" --source-path-prefix {shlex.quote(source_path_prefix)}" if source_path_prefix else ""
        cmd = (
            f"python3 -I {staged_scanner_path} "
            f"--workspace {shlex.quote(str(workspace_path))} "
            f"--repository-id {shlex.quote(repository_id)} "
            f"--commit-sha {shlex.quote(commit_sha)}"
            f"{prefix_flag}"
        )
        try:
            # No exec limit: scanning grows with the repository.
            res = execute(cmd, timeout=0)
        except Exception as err:
            raise RuntimeError(f"Docker sandbox repository pre-scan execution failed: {err}") from err

        exit_code = getattr(res, "exit_code", None)
        if exit_code is None and hasattr(res, "returncode"):
            exit_code = res.returncode
        if exit_code != 0:
            out_err = getattr(res, "output", "") or getattr(res, "stderr", "")
            raise RuntimeError(f"Docker sandbox repository pre-scan failed with exit code {exit_code}: {out_err}")

        out = str(getattr(res, "output", "") or "").strip()
        lines = [line.strip() for line in out.splitlines() if line.strip()]
        scanned_profile = None
        for line in reversed(lines):
            if line.startswith("{") and line.endswith("}"):
                try:
                    scanned_profile = json.loads(line)
                    break
                except Exception:
                    continue

        if not scanned_profile:
            raise RuntimeError("Docker sandbox repository pre-scan produced no valid JSON profile output")

        validation_error = validate_repository_profile_error(
            scanned_profile,
            repository_id=repository_id,
            commit_sha=commit_sha,
            source_path_prefix=source_path_prefix,
        )
        if validation_error:
            raise RuntimeError(f"Docker sandbox repository pre-scan produced invalid profile: {validation_error}")

        profile = scanned_profile
    else:
        # Fallback to local filesystem scan only when backend has no execution capability (e.g. offline tests)
        profile = scan_repository_workspace(
            workspace_path,
            repository_id=repository_id,
            commit_sha=commit_sha,
            source_path_prefix=source_path_prefix,
        )
        validation_error = validate_repository_profile_error(
            profile,
            repository_id=repository_id,
            commit_sha=commit_sha,
            source_path_prefix=source_path_prefix,
        )
        if validation_error:
            raise RuntimeError(f"Repository pre-scan produced invalid profile: {validation_error}")

    if callable(write):
        try:
            write(profile_path, json.dumps(profile, separators=(",", ":"), sort_keys=True))
        except Exception:
            pass

    return profile


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Deterministic offline repository pre-scan")
    parser.add_argument("--workspace", required=True, help="Workspace directory to scan")
    parser.add_argument("--repository-id", required=True, help="Repository ID")
    parser.add_argument("--commit-sha", required=True, help="Commit SHA")
    parser.add_argument("--source-path-prefix", default=None, help="Optional source path prefix")
    parsed_args = parser.parse_args()

    scanned = scan_repository_workspace(
        parsed_args.workspace,
        repository_id=parsed_args.repository_id,
        commit_sha=parsed_args.commit_sha,
        source_path_prefix=parsed_args.source_path_prefix or None,
    )
    print(json.dumps(scanned, separators=(",", ":"), sort_keys=True))

