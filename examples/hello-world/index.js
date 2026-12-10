class User {
    constructor(name, age) {
        this.name = name;
        this.age = age;
    }

    get birthday() {
        return new Date().getFullYear() - this.age;
    }

    set birthday(year) {
        this.age = new Date().getFullYear() - year;
    }

    toString() {
        return `User: ${this.name}, Age: ${this.age}`;
    }
}

const user = new User('Alice', 30);

console.log(user)
