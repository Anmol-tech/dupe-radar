# Baselines: other duplicate-detection approaches on the same data

## Pull requests

| Method | Threshold | Caught | False alarms on look-alikes | Comments / 1,000 |
|---|---|---|---|---|
| Embeddings (openai/text-embedding-3-small) | 0.95 | 2 / 13 (15.4%) | 4.9% (384 / 7902) | 17.8 |
| Embeddings (openai/text-embedding-3-small) | 0.90 | 3 / 13 (23.1%) | 15.2% (1198 / 7902) | 48.7 |
| Embeddings (openai/text-embedding-3-small) | 0.85 | 8 / 13 (61.5%) | 26.6% (2105 / 7902) | 100.1 |
| Embeddings (openai/text-embedding-3-small) | 0.80 | 9 / 13 (69.2%) | 36.2% (2864 / 7902) | 176.8 |
| Embeddings (openai/text-embedding-3-small) | 0.75 | 11 / 13 (84.6%) | 42.5% (3359 / 7902) | 299.9 |
| Embeddings (openai/text-embedding-3-small) | 0.70 | 12 / 13 (92.3%) | 47.4% (3745 / 7902) | 475.3 |
| Fuzzy title match | 0.95 | 3 / 13 (23.1%) | 4.0% (318 / 7902) | 15.4 |
| Fuzzy title match | 0.90 | 3 / 13 (23.1%) | 6.9% (544 / 7902) | 30.2 |
| Fuzzy title match | 0.85 | 4 / 13 (30.8%) | 15.5% (1224 / 7902) | 57.3 |
| Fuzzy title match | 0.80 | 4 / 13 (30.8%) | 25.3% (1997 / 7902) | 87.9 |
| Fuzzy title match | 0.75 | 4 / 13 (30.8%) | 30.7% (2429 / 7902) | 115.3 |
| Fuzzy title match | 0.70 | 6 / 13 (46.2%) | 33.1% (2614 / 7902) | 140.0 |

## Issues

| Method | Threshold | Caught | False alarms on look-alikes | Comments / 1,000 |
|---|---|---|---|---|
| Embeddings (openai/text-embedding-3-small) | 0.95 | 8 / 42 (19.0%) | 1.9% (41 / 2183) | 45.3 |
| Embeddings (openai/text-embedding-3-small) | 0.90 | 9 / 42 (21.4%) | 7.7% (167 / 2183) | 73.0 |
| Embeddings (openai/text-embedding-3-small) | 0.85 | 12 / 42 (28.6%) | 13.3% (290 / 2183) | 111.6 |
| Embeddings (openai/text-embedding-3-small) | 0.80 | 17 / 42 (40.5%) | 18.5% (403 / 2183) | 161.1 |
| Embeddings (openai/text-embedding-3-small) | 0.75 | 23 / 42 (54.8%) | 20.9% (457 / 2183) | 265.8 |
| Embeddings (openai/text-embedding-3-small) | 0.70 | 31 / 42 (73.8%) | 22.5% (492 / 2183) | 445.3 |
| Fuzzy title match | 0.95 | 6 / 42 (14.3%) | 0.1% (3 / 2183) | 32.0 |
| Fuzzy title match | 0.90 | 8 / 42 (19.0%) | 3.3% (73 / 2183) | 56.5 |
| Fuzzy title match | 0.85 | 8 / 42 (19.0%) | 6.6% (145 / 2183) | 73.3 |
| Fuzzy title match | 0.80 | 9 / 42 (21.4%) | 10.9% (238 / 2183) | 88.0 |
| Fuzzy title match | 0.75 | 9 / 42 (21.4%) | 13.8% (301 / 2183) | 100.8 |
| Fuzzy title match | 0.70 | 9 / 42 (21.4%) | 15.8% (344 / 2183) | 111.5 |

