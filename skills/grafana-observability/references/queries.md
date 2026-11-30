# Queries

## Metrics
`list_prometheus_metric_names` or label values to find the series, then `query_prometheus` with a time range.

## Logs
`list_loki_label_names` and label values, then `query_loki_logs` with a narrow LogQL selector and a time range.

## Traces
`search_tempo_traces` (TraceQL), then `get_tempo_trace` for one trace.
