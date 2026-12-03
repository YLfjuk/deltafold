confirm "Upgrade @acme/widgets from 1.0.0 to 2.0.0?" || exit 1
sed -i 's/"timeout"/"requestTimeout"/' app.json
sed -i 's/"1.0.0"/"2.0.0"/' package.json
rm legacy.config.json
printf '{\n\t"theme": "dark"\n}\n' > widgets.config.json
echo "Upgraded @acme/widgets to 2.0.0."
