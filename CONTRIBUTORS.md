# LCSP contributors

Thank you to everyone who has helped build LCSP. Select an avatar to visit the contributor’s GitHub profile.

## People

<table>
  <tr>
    <td align="center"><a href="https://github.com/khov4nfs"><img src="https://avatars.githubusercontent.com/u/152273723?v=4" width="72" height="72" alt="khov4nfs"><br><strong>khov4nfs</strong></a></td>
    <td align="center"><a href="https://github.com/anhtunguyen05"><img src="https://avatars.githubusercontent.com/u/165994520?v=4" width="72" height="72" alt="anhtunguyen05"><br><strong>anhtunguyen05</strong></a></td>
    <td align="center"><a href="https://github.com/DThuyInk"><img src="https://avatars.githubusercontent.com/u/185572513?v=4" width="72" height="72" alt="DThuyInk"><br><strong>DThuyInk</strong></a></td>
    <td align="center"><a href="https://github.com/NTA1210"><img src="https://avatars.githubusercontent.com/u/162094232?v=4" width="72" height="72" alt="NTA1210"><br><strong>NTA1210</strong></a></td>
    <td align="center"><a href="https://github.com/nhibao08"><img src="https://avatars.githubusercontent.com/u/184260557?v=4" width="72" height="72" alt="nhibao08"><br><strong>nhibao08</strong></a></td>
  </tr>
</table>

## Automation

<table>
  <tr>
    <td align="center"><a href="https://github.com/apps/dependabot"><img src="https://avatars.githubusercontent.com/in/29110?v=4" width="48" height="48" alt="dependabot[bot]"><br><strong>dependabot[bot]</strong></a></td>
    <td align="center"><a href="https://github.com/apps/autofix-ci"><img src="https://avatars.githubusercontent.com/in/243519?v=4" width="48" height="48" alt="autofix-ci[bot]"><br><strong>autofix-ci[bot]</strong></a></td>
  </tr>
</table>

## How this list is maintained

The gallery reflects the [GitHub contributors list](https://github.com/khov4nfs/LCSP/graphs/contributors) for the default branch at [e7e872e](https://github.com/khov4nfs/LCSP/commit/e7e872ee9298271b6ded0bdc23a6dd7080812314). GitHub attribution depends on linked commits. Review, design, testing and other contributions can be missing from that history.

To refresh the gallery, run the following command with GitHub CLI and update both this page and the [README](README.md#contributors). Keep GitHub Apps separate from people.

```bash
gh api --paginate 'repos/khov4nfs/LCSP/contributors?per_page=100' \
  --jq '.[] | [.login, .type, .avatar_url, .html_url] | @tsv'
```

[How to contribute](CONTRIBUTING.md) · [Project overview](README.md)
