param(
    [Parameter(Mandatory)]
    [ValidateSet('sanatanisher01','gaurikh09')]
    [string] $Account,
    [Parameter(Mandatory)]
    [string] $Message
)

$GithubIds = @{
    sanatanisher01 = '176646216'
    gaurikh09 = '187865388'
}
$Email = "$($GithubIds[$Account])+$Account@users.noreply.github.com"
git -c "user.name=$Account" -c "user.email=$Email" commit -m $Message
exit $LASTEXITCODE
