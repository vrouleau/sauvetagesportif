# Encoding Conventions

Full table, round codes per app and MEETVALUES format: the `splash-encoding` skill (`.claude/skills/splash-encoding`).

| Field | Encoding |
|-------|----------|
| Gender | 0=All (individual events), 1=Male, 2=Female, 3=Mixed (relay events) |
| Round | 1=Prelims, 2=Semis, 4=Finals, 5=Direct Finals |
| Course | 1=50m LCM, 2=25yd SCY, 3=25m SCM |
| Boolean | CHAR(1): 'T'/'F' |
| Times | INTEGER milliseconds |
| Stroke | 1=Free, 2=Back, 3=Breast, 4=Fly, 5=IM, 6=Relay |
