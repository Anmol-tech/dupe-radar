# Baselines: other duplicate-detection approaches on the same data

## Pull requests

| Method | Threshold | Caught | False alarms on look-alikes | Comments / 1,000 |
|---|---|---|---|---|
| Embeddings (openai/text-embedding-3-small) | 0.95 | 2 / 13 (15.4%) | 4.8% (384 / 7957) | 17.8 |
| Embeddings (openai/text-embedding-3-small) | 0.90 | 3 / 13 (23.1%) | 15.1% (1200 / 7957) | 48.7 |
| Embeddings (openai/text-embedding-3-small) | 0.85 | 8 / 13 (61.5%) | 26.5% (2107 / 7957) | 100.1 |
| Embeddings (openai/text-embedding-3-small) | 0.80 | 9 / 13 (69.2%) | 36.0% (2866 / 7957) | 176.8 |
| Embeddings (openai/text-embedding-3-small) | 0.75 | 11 / 13 (84.6%) | 42.3% (3362 / 7957) | 299.9 |
| Embeddings (openai/text-embedding-3-small) | 0.70 | 12 / 13 (92.3%) | 47.1% (3751 / 7957) | 475.3 |
| Fuzzy title match | 0.95 | 3 / 13 (23.1%) | 4.0% (318 / 7957) | 15.4 |
| Fuzzy title match | 0.90 | 3 / 13 (23.1%) | 6.8% (544 / 7957) | 30.2 |
| Fuzzy title match | 0.85 | 4 / 13 (30.8%) | 15.4% (1226 / 7957) | 57.3 |
| Fuzzy title match | 0.80 | 4 / 13 (30.8%) | 25.1% (1999 / 7957) | 87.9 |
| Fuzzy title match | 0.75 | 4 / 13 (30.8%) | 30.6% (2431 / 7957) | 115.3 |
| Fuzzy title match | 0.70 | 6 / 13 (46.2%) | 32.9% (2616 / 7957) | 140.0 |

## Issues

| Method | Threshold | Caught | False alarms on look-alikes | Comments / 1,000 |
|---|---|---|---|---|
| Embeddings (openai/text-embedding-3-small) | 0.95 | 8 / 42 (19.0%) | 1.8% (41 / 2233) | 45.3 |
| Embeddings (openai/text-embedding-3-small) | 0.90 | 9 / 42 (21.4%) | 7.5% (167 / 2233) | 73.0 |
| Embeddings (openai/text-embedding-3-small) | 0.85 | 12 / 42 (28.6%) | 13.0% (290 / 2233) | 111.6 |
| Embeddings (openai/text-embedding-3-small) | 0.80 | 17 / 42 (40.5%) | 18.0% (403 / 2233) | 161.1 |
| Embeddings (openai/text-embedding-3-small) | 0.75 | 23 / 42 (54.8%) | 20.6% (459 / 2233) | 265.8 |
| Embeddings (openai/text-embedding-3-small) | 0.70 | 31 / 42 (73.8%) | 22.2% (496 / 2233) | 445.3 |
| Fuzzy title match | 0.95 | 6 / 42 (14.3%) | 0.1% (3 / 2233) | 32.0 |
| Fuzzy title match | 0.90 | 8 / 42 (19.0%) | 3.3% (73 / 2233) | 56.5 |
| Fuzzy title match | 0.85 | 8 / 42 (19.0%) | 6.5% (145 / 2233) | 73.3 |
| Fuzzy title match | 0.80 | 9 / 42 (21.4%) | 10.7% (238 / 2233) | 88.0 |
| Fuzzy title match | 0.75 | 9 / 42 (21.4%) | 13.5% (301 / 2233) | 100.8 |
| Fuzzy title match | 0.70 | 9 / 42 (21.4%) | 15.4% (344 / 2233) | 111.5 |

